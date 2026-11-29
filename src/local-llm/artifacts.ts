import type { LocalModelEntry } from './types';

export type ArtifactFailureCode =
  | 'NETWORK_UNREACHABLE' | 'CSP_BLOCKED' | 'CORS_BLOCKED' | 'HTTP_ERROR'
  | 'ARTIFACT_MISSING' | 'STORAGE_ERROR' | 'GPU_INIT_FAILED' | 'GPU_OOM'
  | 'MODEL_INIT_FAILED' | 'CANCELLED' | 'UNKNOWN';

export interface CspViolation {
  readonly artifactId: string | null;
  readonly blockedHost: string | null;
  readonly effectiveDirective: string;
  readonly disposition: string;
}

export interface ArtifactProbe {
  readonly id: string;
  readonly url: string;
  readonly finalUrl: string | null;
  readonly status: number | null;
  readonly ok: boolean;
  readonly errorCode: ArtifactFailureCode | null;
  readonly message: string;
  readonly checkedBytes: number;
  readonly csp: CspViolation | null;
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

/**
 * Tracks CSP violations per artifact. It deliberately keeps the blocked URL's
 * hostname only (never path/query) and the current artifact ID so a failure
 * cannot be classified as CSP merely because some unrelated request was blocked.
 */
export class CspViolationTracker {
  private currentArtifactId: string | null = null;
  private readonly violations: CspViolation[] = [];
  private readonly target: EventTarget | null;
  private readonly handler = (event: Event) => {
    const csp = event as Event & { blockedURI?: string; effectiveDirective?: string; disposition?: string };
    let blockedHost: string | null = null;
    try { blockedHost = csp.blockedURI ? new URL(csp.blockedURI).hostname : null; } catch { /* non-URL directive */ }
    this.violations.push({
      artifactId: this.currentArtifactId,
      blockedHost,
      effectiveDirective: String(csp.effectiveDirective ?? '').slice(0, 80),
      disposition: String(csp.disposition ?? '').slice(0, 32),
    });
    if (this.violations.length > 20) this.violations.shift();
  };

  constructor(target: EventTarget | null = typeof document === 'undefined' ? null : document) {
    this.target = target;
    this.target?.addEventListener('securitypolicyviolation', this.handler);
  }

  begin(artifactId: string): void { this.currentArtifactId = artifactId; }
  end(): void { this.currentArtifactId = null; }

  lastFor(artifactId: string): CspViolation | null {
    for (let index = this.violations.length - 1; index >= 0; index -= 1) {
      if (this.violations[index].artifactId === artifactId) return this.violations[index];
    }
    return null;
  }

  dispose(): void {
    this.target?.removeEventListener('securitypolicyviolation', this.handler);
    this.currentArtifactId = null;
  }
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
  cspTracker: CspViolationTracker = new CspViolationTracker(),
): Promise<ArtifactProbeReport> {
  const probes: ArtifactProbe[] = [];
  try {
    for (const artifact of artifactUrls(source)) {
      if (signal?.aborted) {
        probes.push({ id: artifact.id, url: artifact.url, finalUrl: null, status: null, ok: false,
          errorCode: 'CANCELLED', message: 'Probe cancelled', checkedBytes: 0, csp: null });
        return report(probes, 'CANCELLED', 'Model artifact probe was cancelled.', entry);
      }
      probes.push(await probeOne(fetchImpl, artifact.id, artifact.url, signal, cspTracker));
      const failed = probes[probes.length - 1];
      if (!failed.ok) return report(probes, failed.errorCode ?? 'UNKNOWN', failed.message, entry);
    }
    return report(probes, null, null, entry);
  } finally {
    cspTracker.dispose();
  }
}

async function probeOne(fetchImpl: FetchLike, id: string, url: string, signal: AbortSignal | undefined,
  cspTracker: CspViolationTracker): Promise<ArtifactProbe> {
  let response: Response | undefined;
  let timedOut = false;
  let externalAborted = false;
  const controller = new AbortController();
  const onAbort = () => { externalAborted = true; controller.abort(); };
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 8_000);
  cspTracker.begin(id);
  try {
    response = await fetchImpl(url, {
      method: 'GET', mode: 'cors', redirect: 'follow', cache: 'no-store', signal: controller.signal,
      headers: { Range: 'bytes=0-0' },
    });
    const finalUrl = response.url || null;
    if (response.type === 'opaque') {
      const csp = cspTracker.lastFor(id);
      return { id, url, finalUrl, status: response.status, ok: false, errorCode: csp ? 'CSP_BLOCKED' : 'CORS_BLOCKED',
        message: csp ? cspMessage(id, csp) : 'Opaque response; CORS headers are missing', checkedBytes: 0, csp };
    }
    if (!response.ok) {
      const csp = cspTracker.lastFor(id);
      const code: ArtifactFailureCode = csp ? 'CSP_BLOCKED' : response.status === 404 ? 'ARTIFACT_MISSING' : 'HTTP_ERROR';
      return { id, url, finalUrl, status: response.status, ok: false, errorCode: code,
        message: csp ? cspMessage(id, csp) : 'HTTP ' + response.status, checkedBytes: 0, csp };
    }
    const reader = response.body?.getReader();
    if (!reader) {
      return { id, url, finalUrl, status: response.status, ok: true, errorCode: null,
        message: 'Headers reachable', checkedBytes: 0, csp: null };
    }
    // The timer remains armed through the body read. A server that sends
    // headers but stalls the body is cancelled by the same abort controller.
    const chunk = await reader.read();
    await reader.cancel().catch(() => undefined);
    return { id, url, finalUrl, status: response.status, ok: true, errorCode: null,
      message: 'Range/headers/body reachable', checkedBytes: chunk.value?.byteLength ?? 0, csp: null };
  } catch (error) {
    // CSP violation events are delivered as tasks; let a pending event identify
    // the current artifact before falling back to a generic network failure.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const csp = cspTracker.lastFor(id);
    const message = timedOut ? 'Artifact request timed out after 8 s'
      : String(error instanceof Error ? error.message : error).slice(0, 240);
    const code: ArtifactFailureCode = csp ? 'CSP_BLOCKED'
      : timedOut ? 'NETWORK_UNREACHABLE'
        : externalAborted || signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')
          ? 'CANCELLED' : 'NETWORK_UNREACHABLE';
    return { id, url, finalUrl: response?.url || null, status: response?.status ?? null, ok: false,
      errorCode: code, message: csp ? cspMessage(id, csp) : message, checkedBytes: 0, csp };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    cspTracker.end();
  }
}

function cspMessage(artifactId: string, csp: CspViolation): string {
  return 'CSP blocked ' + artifactId
    + (csp.blockedHost ? ' at ' + csp.blockedHost : '')
    + (csp.effectiveDirective ? ' (' + csp.effectiveDirective + ')' : '');
}

function report(probes: readonly ArtifactProbe[], failureCode: ArtifactFailureCode | null, failureMessage: string | null,
  entry: LocalModelEntry): ArtifactProbeReport {
  return { ok: failureCode === null, failureCode, failureMessage, probes, finalDownloadBytes: entry.downloadBytes };
}
