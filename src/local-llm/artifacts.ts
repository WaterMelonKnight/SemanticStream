import type { LocalModelEntry } from './types';

export type ArtifactFailureCode =
  | 'NETWORK_UNREACHABLE' | 'CSP_BLOCKED' | 'CORS_BLOCKED' | 'HTTP_ERROR'
  | 'ARTIFACT_MISSING' | 'STORAGE_ERROR' | 'GPU_INIT_FAILED' | 'GPU_OOM'
  | 'MODEL_INIT_FAILED' | 'CANCELLED' | 'UNKNOWN';

export interface ArtifactProbe {
  readonly id: string;
  readonly url: string;
  readonly finalUrl: string | null;
  readonly status: number | null;
  readonly ok: boolean;
  readonly errorCode: ArtifactFailureCode | null;
  readonly message: string;
  readonly checkedBytes: number;
}

export interface ArtifactSource {
  readonly mode: 'official' | 'local-static';
  readonly modelBaseUrl: string;
  readonly modelLibUrl: string;
}

export interface ArtifactProbeReport {
  readonly ok: boolean;
  readonly failureCode: ArtifactFailureCode | null;
  readonly failureMessage: string | null;
  readonly probes: readonly ArtifactProbe[];
  readonly finalDownloadBytes: number | null;
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

/** The official locked WebLLM model resources. No arbitrary proxy or mirror is accepted here. */
export function officialSource(entry: LocalModelEntry): ArtifactSource {
  return { mode: 'official', modelBaseUrl: entry.sourceUrl, modelLibUrl: entry.modelLibUrl };
}

/** A local static source is an explicit same-origin (or otherwise operator-controlled) base. */
export function localStaticSource(baseUrl: string, modelLibUrl: string): ArtifactSource {
  let base = baseUrl.replace(/\/+$/, '');
  if (!/\/resolve\/.+\//.test(base + '/')) base += '/resolve/main';
  return { mode: 'local-static', modelBaseUrl: base, modelLibUrl };
}

export function artifactUrls(source: ArtifactSource): readonly { id: string; url: string }[] {
  const root = source.modelBaseUrl.replace(/\/+$/, '');
  const base = source.mode === 'official' ? root + '/resolve/main/' : root + '/';
  return [
    { id: 'config', url: base + 'mlc-chat-config.json' },
    { id: 'tokenizer', url: base + 'tokenizer.json' },
    { id: 'manifest', url: base + 'ndarray-cache.json' },
    { id: 'weights-shard-0', url: base + 'params_shard_0.bin' },
    { id: 'wasm', url: source.modelLibUrl },
  ];
}

export async function probeModelArtifacts(
  fetchImpl: FetchLike,
  entry: LocalModelEntry,
  source: ArtifactSource = officialSource(entry),
  signal?: AbortSignal,
): Promise<ArtifactProbeReport> {
  const probes: ArtifactProbe[] = [];
  for (const artifact of artifactUrls(source)) {
    if (signal?.aborted) {
      probes.push({ id: artifact.id, url: artifact.url, finalUrl: null, status: null, ok: false,
        errorCode: 'CANCELLED', message: 'Probe cancelled', checkedBytes: 0 });
      return report(probes, 'CANCELLED', 'Model artifact probe was cancelled.', entry);
    }
    probes.push(await probeOne(fetchImpl, artifact.id, artifact.url, signal));
    const failed = probes[probes.length - 1];
    if (!failed.ok) return report(probes, failed.errorCode ?? 'UNKNOWN', failed.message, entry);
  }
  return report(probes, null, null, entry);
}

async function probeOne(fetchImpl: FetchLike, id: string, url: string, signal?: AbortSignal): Promise<ArtifactProbe> {
  let response: Response;
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 8_000);
  try {
    response = await fetchImpl(url, {
      method: 'GET', mode: 'cors', redirect: 'follow', cache: 'no-store', signal: controller.signal,
      headers: { Range: 'bytes=0-0' },
    });
  } catch (error) {
    const message = timedOut ? 'Artifact request timed out after 8 s'
      : String(error instanceof Error ? error.message : error).slice(0, 240);
    const code: ArtifactFailureCode = timedOut ? 'NETWORK_UNREACHABLE'
      : signal?.aborted || (error instanceof DOMException && error.name === 'AbortError') ? 'CANCELLED'
        : /csp|content security policy/i.test(message) ? 'CSP_BLOCKED' : 'NETWORK_UNREACHABLE';
    return { id, url, finalUrl: null, status: null, ok: false, errorCode: code, message, checkedBytes: 0 };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const finalUrl = response.url || null;
  if (response.type === 'opaque') {
    return { id, url, finalUrl, status: response.status, ok: false, errorCode: 'CORS_BLOCKED',
      message: 'Opaque response; CORS headers are missing', checkedBytes: 0 };
  }
  if (!response.ok) {
    const code: ArtifactFailureCode = response.status === 404 ? 'ARTIFACT_MISSING' : 'HTTP_ERROR';
    return { id, url, finalUrl, status: response.status, ok: false, errorCode: code,
      message: 'HTTP ' + response.status, checkedBytes: 0 };
  }
  try {
    const reader = response.body?.getReader();
    if (!reader) {
      return { id, url, finalUrl, status: response.status, ok: true, errorCode: null, message: 'Headers reachable', checkedBytes: 0 };
    }
    const chunk = await reader.read();
    await reader.cancel().catch(() => undefined);
    return { id, url, finalUrl, status: response.status, ok: true, errorCode: null,
      message: 'Range/headers reachable', checkedBytes: chunk.value?.byteLength ?? 0 };
  } catch (error) {
    return { id, url, finalUrl, status: response.status, ok: false, errorCode: 'NETWORK_UNREACHABLE',
      message: String(error instanceof Error ? error.message : error).slice(0, 240), checkedBytes: 0 };
  }
}

function report(probes: readonly ArtifactProbe[], failureCode: ArtifactFailureCode | null, failureMessage: string | null,
  entry: LocalModelEntry): ArtifactProbeReport {
  return { ok: failureCode === null, failureCode, failureMessage, probes, finalDownloadBytes: entry.downloadBytes };
}
