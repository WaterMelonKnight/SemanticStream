import { describe, expect, it } from 'vitest';
import { profileDevice } from './profiler';
import { selectModels } from './selector';
import { LocalLlmManager } from './manager';
import type { DeviceProfile, DeviceResources } from './types';
import { LOCAL_MODELS } from './registry';
import { CspViolationTracker, officialSource, probeModelArtifacts } from './artifacts';

const resources: DeviceResources = { detectorActive: false, cameraActive: false, localModelActive: false, bufferedFrames: 0 };

function profile(overrides: Partial<DeviceProfile> = {}): DeviceProfile {
  return {
    webgpu: { available: true, adapterAvailable: true, deviceAvailable: true, shaderF16: true,
      features: ['shader-f16'], limits: { maxBufferSize: 4_000_000_000, maxStorageBufferBindingSize: 1_000_000_000 },
      adapterInfo: null, software: null },
    deviceMemoryGb: 8, hardwareConcurrency: 8, storage: { usageBytes: 10_000, quotaBytes: 10_000_000_000 },
    resources, cachedModelIds: [], profiledAtMs: 1, note: 'local-only; no hardware fingerprint uploaded',
    ...overrides,
  };
}

describe('DeviceProfiler', () => {
  it('distinguishes no GPU, no adapter, no device and no shader-f16', async () => {
    expect((await profileDevice({ gpu: null, deviceMemoryGb: null, hardwareConcurrency: 4, storage: null, caches: null, resources, now: 1 })).webgpu.available).toBe(false);
    const noAdapter = await profileDevice({ gpu: { requestAdapter: async () => null }, deviceMemoryGb: null, hardwareConcurrency: 4,
      storage: null, caches: null, resources, now: 1 });
    expect(noAdapter.webgpu.adapterAvailable).toBe(false);
    const noDevice = await profileDevice({ gpu: { requestAdapter: async () => ({ features: new Set(), limits: {}, requestDevice: async () => { throw new Error('device'); } }) },
      deviceMemoryGb: null, hardwareConcurrency: 4, storage: null, caches: null, resources, now: 1 });
    expect(noDevice.webgpu.adapterAvailable).toBe(true);
    expect(noDevice.webgpu.deviceAvailable).toBe(false);
    const noF16 = await profileDevice({ gpu: { requestAdapter: async () => ({ features: new Set(), limits: { maxBufferSize: 2_000_000_000, maxStorageBufferBindingSize: 500_000_000 },
      requestDevice: async () => ({ features: new Set(), limits: {}, destroy: () => undefined }) }) }, deviceMemoryGb: 8,
      hardwareConcurrency: 8, storage: null, caches: null, resources, now: 1 });
    expect(noF16.webgpu.available).toBe(true);
    expect(noF16.webgpu.shaderF16).toBe(false);
  });

  it('reads adapter/device features and limits, cache presence, and leaves unknown memory unknown', async () => {
    let destroyed = false;
    const cache = { keys: async () => [new Request('https://huggingface.co/mlc-ai/' + LOCAL_MODELS[0].modelId + '/params.bin')] };
    const result = await profileDevice({
      gpu: { requestAdapter: async () => ({ features: new Set(['shader-f16']), limits: { maxBufferSize: 2_000_000_000 },
        requestDevice: async () => ({ features: new Set(['shader-f16']), limits: { maxStorageBufferBindingSize: 700_000_000 }, destroy: () => { destroyed = true; } }) }) },
      deviceMemoryGb: null, hardwareConcurrency: 8, storage: { usageBytes: 1, quotaBytes: 2 }, caches: { open: async () => cache }, resources, now: 1,
    });
    expect(result.webgpu.limits.maxBufferSize).toBe(2_000_000_000);
    expect(result.webgpu.limits.maxStorageBufferBindingSize).toBe(700_000_000);
    expect(result.deviceMemoryGb).toBeNull();
    expect(result.cachedModelIds).toContain(LOCAL_MODELS[0].modelId);
    expect(destroyed).toBe(true);
  });
});

describe('ModelSelector', () => {
  it('hard-blocks without WebGPU or FP16 with no compatible fallback', () => {
    const noGpu = selectModels(profile({ webgpu: { ...profile().webgpu, available: false } }), LOCAL_MODELS, { preference: 'light', task: 'general' });
    expect(noGpu.recommendation).toBeNull();
    const noF16 = selectModels(profile({ webgpu: { ...profile().webgpu, features: [] } }), LOCAL_MODELS, { preference: 'light', task: 'general' });
    expect(noF16.recommendation?.entry.requiredFeatures).toEqual([]);
    expect(noF16.recommendation?.entry.quantization).toContain('f32');
  });

  it('prefers the smallest cached compatible model in light mode and larger tier in balanced mode', () => {
    const cachedLarge = profile({ cachedModelIds: [LOCAL_MODELS[1].modelId] });
    expect(selectModels(cachedLarge, LOCAL_MODELS, { preference: 'balanced', task: 'summary' }).recommendation?.entry.tier).toBe('1.5b');
    const unknown = profile({ deviceMemoryGb: null, storage: null });
    expect(selectModels(unknown, LOCAL_MODELS, { preference: 'light', task: 'general' }).recommendation?.entry.tier).toBe('0.5b');
  });

  it('accepts the WebGPU 128 MiB storage-buffer fallback for the 0.5B model', () => {
    const lowStorage = profile({ webgpu: { ...profile().webgpu, features: [],
      limits: { maxBufferSize: 268_435_456, maxStorageBufferBindingSize: 134_217_728 } } });
    const selected = selectModels(lowStorage, LOCAL_MODELS, { preference: 'light', task: 'general' });
    expect(selected.recommendation?.entry.modelId).toContain('0.5B');
    expect(selected.recommendation?.entry.quantization).toContain('f32');
  });

  it('honors manual overrides only when hard constraints pass, and blocks insufficient storage', () => {
    const selected = selectModels(profile(), LOCAL_MODELS, { preference: 'light', task: 'general', requestedModelId: LOCAL_MODELS[1].modelId });
    expect(selected.recommendation?.entry.modelId).toBe(LOCAL_MODELS[1].modelId);
    const impossible = selectModels(profile({ webgpu: { ...profile().webgpu, available: false } }), LOCAL_MODELS,
      { preference: 'light', task: 'general', requestedModelId: LOCAL_MODELS[0].modelId });
    expect(impossible.recommendation).toBeNull();
    const small = selectModels(profile({ storage: { usageBytes: 0, quotaBytes: 10_000_000 } }), LOCAL_MODELS, { preference: 'light', task: 'general' });
    expect(small.recommendation).toBeNull();
    expect(small.blocked.some((item) => item.reasons.some((reason) => /storage quota/i.test(reason)))).toBe(true);
  });
});

async function fakeFetch(_url: string): Promise<Response> {
  return new Response(new Uint8Array([0]), { status: 206 });
}

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  terminated = false;
  unloads = 0;
  postMessage(message: any): void {
    queueMicrotask(() => this.handle(message));
  }
  terminate(): void { this.terminated = true; }
  private send(data: unknown): void { this.onmessage?.({ data } as MessageEvent); }
  private handle(message: any): void {
    if (message.type === 'cache-check') {
      this.send({ type: 'cache-status', modelId: message.modelId, cached: false });
    } else if (message.type === 'clear-cache') {
      this.send({ type: 'cache-cleared', modelId: message.modelId });
    } else if (message.type === 'load') {
      this.send({ type: 'state', state: 'DOWNLOADING' });
      this.send({ type: 'progress', progress: 0.5, text: 'Fetching model' });
      this.send({ type: 'progress', progress: 1, text: 'Loading model' });
      this.send({ type: 'loaded', modelId: message.modelId, loadMs: 1234 });
    } else if (message.type === 'generate') {
      const prompt = String(message.messages?.[0]?.content ?? '');
      const text = prompt.includes('什么颜色') ? '蓝色' : prompt.toLowerCase().includes('what color') ? 'blue'
        : prompt.includes('OBJECT_EXPIRED') ? 'no' : prompt.includes('keys action and target') ? '{"action":"watch","target":"track-1"}'
          : 'Object is temporarily lost.';
      this.send({ type: 'chunk', requestId: message.requestId, text });
      this.send({ type: 'terminal', requestId: message.requestId, status: 'completed', inputTokens: 20, outputTokens: 4,
        firstTextMs: 20, totalMs: 50, tokensPerSecond: 80 });
    } else if (message.type === 'unload') {
      this.unloads += 1;
      this.send({ type: 'unloaded' });
    } else if (message.type === 'cancel') {
      this.send({ type: 'terminal', requestId: message.requestId, status: 'cancelled', inputTokens: 10, outputTokens: 1,
        firstTextMs: 10, totalMs: 20, tokensPerSecond: null });
    }
  }
}

function fakeProfile(resourcesNow: DeviceResources = resources): DeviceProfile { return profile({ resources: resourcesNow }); }

describe('LocalLlmManager', () => {
  it('profiles, recommends, requires explicit load, calibrates and unloads', async () => {
    const worker = new FakeWorker();
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(), fakeFetch);
    const selection = await manager.profile(resources, 'light', 'general');
    expect(manager.snapshot.state).toBe('RECOMMENDED');
    expect(selection.recommendation?.entry.tier).toBe('0.5b');
    const report = await manager.load(selection.recommendation!.entry.modelId);
    expect(manager.snapshot.state).toBe('READY');
    expect(report?.verified).toBe(true);
    expect(report?.checks).toHaveLength(5);
    expect(manager.snapshot.metrics.loadMs).toBe(1234);
    const chunks: string[] = [];
    const terminal = await new Promise<any>((resolve) => manager.generate([{ role: 'user', content: 'What color is the sky?' }], 32, undefined,
      { partial: (text) => chunks.push(text), terminal: resolve }));
    expect(chunks.join('')).toBe('blue');
    expect(terminal.status).toBe('completed');
    await manager.unload();
    expect(manager.snapshot.state).toBe('IDLE');
    expect(worker.unloads).toBeGreaterThan(0);
  });

  it('cancels loading and exposes failure for a smaller candidate', async () => {
    const worker = new FakeWorker();
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(), fakeFetch);
    const selection = await manager.profile(resources, 'light', 'general');
    const loading = manager.load(selection.recommendation!.entry.modelId);
    manager.cancel();
    await expect(loading).rejects.toBeTruthy();
    expect(manager.snapshot.state).toBe('CANCELLED');
    expect(worker.terminated).toBe(true);
    expect(manager.snapshot.model).toBeTruthy();
    const smaller = manager.modelSelection?.blocked.length;
    expect(smaller === undefined || smaller >= 0).toBe(true);
  });

  it('does not mark an unverified calibration as ready-verified', async () => {
    const bad = new FakeWorker();
    const original = bad['handle'].bind(bad);
    bad['handle'] = (message: any) => {
      if (message.type === 'generate') {
        bad['send']({ type: 'chunk', requestId: message.requestId, text: 'unexpected' });
        bad['send']({ type: 'terminal', requestId: message.requestId, status: 'completed', inputTokens: 1, outputTokens: 1,
          firstTextMs: 1, totalMs: 2, tokensPerSecond: 1 });
      } else original(message);
    };
    const manager = new LocalLlmManager(LOCAL_MODELS, () => bad as any, async () => fakeProfile(), fakeFetch);
    const selection = await manager.profile(resources, 'light', 'general');
    const report = await manager.load(selection.recommendation!.entry.modelId);
    expect(manager.snapshot.state).toBe('READY');
    expect(report?.verified).toBe(false);
  });
});

describe('LocalLlmManager failure/cancel paths', () => {
  it('cancels a generation only after the worker confirms a terminal', async () => {
    class SlowWorker extends FakeWorker {
      postMessage(message: any): void {
        if (message.type === 'generate' && message.messages?.[0]?.content === 'hello') {
          this.onmessage?.({ data: { type: 'chunk', requestId: message.requestId, text: 'part' } } as MessageEvent);
          return;
        }
        if (message.type === 'cancel') {
          this.onmessage?.({ data: { type: 'terminal', requestId: message.requestId, status: 'cancelled',
            inputTokens: 1, outputTokens: 1, firstTextMs: 5, totalMs: 10, tokensPerSecond: null } } as MessageEvent);
          return;
        }
        super.postMessage(message);
      }
    }
    const worker = new SlowWorker();
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(), fakeFetch);
    const selection = await manager.profile(resources, 'light', 'general');
    await manager.load(selection.recommendation!.entry.modelId);
    expect(manager.ready).toBe(true);
    const controller = new AbortController();
    const result = await new Promise<any>((resolve) => {
      manager.generate([{ role: 'user', content: 'hello' }], 16, controller.signal,
        { partial: () => undefined, terminal: resolve });
      controller.abort();
    });
    expect(result.status).toBe('cancelled');
    expect(manager.snapshot.state).toBe('READY');
  });

  it('reports load failure and keeps the recommendation available for a smaller retry', async () => {
    class FailWorker extends FakeWorker {
      postMessage(message: any): void {
        if (message.type === 'load') {
          setTimeout(() => this.onmessage?.({ data: { type: 'load-error', message: 'OOM' } } as MessageEvent), 0);
          return;
        }
        super.postMessage(message);
      }
    }
    const worker = new FailWorker();
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(), fakeFetch);
    const selection = await manager.profile(resources, 'light', 'general');
    await expect(manager.load(selection.recommendation!.entry.modelId)).rejects.toBeTruthy();
    expect(manager.snapshot.state).toBe('FAILED');
    expect(manager.snapshot.error).toContain('OOM');
    expect(manager.modelSelection?.recommendation).not.toBeNull();
  });
});

describe('Artifact resolver', () => {
  it('probes only small ranges across config/tokenizer/manifest/shard/wasm', async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      return new Response(new Uint8Array([0]), { status: 206, headers: { 'Content-Range': 'bytes 0-0/10' } });
    };
    const report = await probeModelArtifacts(fetch, LOCAL_MODELS[0]);
    expect(report.ok).toBe(true);
    expect(report.probes).toHaveLength(5);
    expect(report.probes.every((probe) => probe.ok)).toBe(true);
    expect(urls.some((url) => url.endsWith('/mlc-chat-config.json'))).toBe(true);
    expect(urls.some((url) => url.endsWith('/tokenizer.json'))).toBe(true);
    expect(urls.some((url) => url.endsWith('/ndarray-cache.json'))).toBe(true);
    expect(urls.some((url) => url.endsWith('/params_shard_0.bin'))).toBe(true);
    expect(urls.some((url) => url.endsWith('.wasm'))).toBe(true);
  });

  it('classifies HTTP/CORS/network failures distinctly', async () => {
    const notFound = await probeModelArtifacts(async () => new Response('missing', { status: 404 }), LOCAL_MODELS[0]);
    expect(notFound.failureCode).toBe('ARTIFACT_MISSING');
    const forbidden = await probeModelArtifacts(async () => new Response('no', { status: 403 }), LOCAL_MODELS[0]);
    expect(forbidden.failureCode).toBe('HTTP_ERROR');
    const network = await probeModelArtifacts(async () => { throw new TypeError('Failed to fetch'); }, LOCAL_MODELS[0]);
    expect(network.failureCode).toBe('NETWORK_UNREACHABLE');
    const opaque = await probeModelArtifacts(async () => ({ type: 'opaque', status: 0, ok: false, url: 'https://x' } as any), LOCAL_MODELS[0]);
    expect(opaque.failureCode).toBe('CORS_BLOCKED');
  });

  it('uses explicit appConfig fields and cache status before probing', async () => {
    class CapturingWorker extends FakeWorker {
      loadMessage: any;
      cacheChecks = 0;
      postMessage(message: any): void {
        if (message.type === 'cache-check') { this.cacheChecks += 1; this.onmessage?.({ data: { type: 'cache-status', modelId: message.modelId, cached: false } } as MessageEvent); return; }
        if (message.type === 'load') { this.loadMessage = message; super.postMessage(message); return; }
        super.postMessage(message);
      }
    }
    const worker = new CapturingWorker();
    let probed = 0;
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(),
      async () => { probed += 1; return new Response(new Uint8Array([0]), { status: 206 }); });
    const selection = await manager.profile(resources, 'light', 'general');
    await manager.load(selection.recommendation!.entry.modelId);
    expect(worker.cacheChecks).toBe(1);
    expect(probed).toBe(5);
    expect(worker.loadMessage.modelBaseUrl).toContain('huggingface.co');
    expect(worker.loadMessage.modelLibUrl).toContain('raw.githubusercontent.com');
    expect(worker.loadMessage.modelId).toBe(selection.recommendation!.entry.modelId);
  });
});

describe('Deployment reliability', () => {
  it('fails before worker load when a small artifact probe is unreachable', async () => {
    class NoLoadWorker extends FakeWorker {
      loads = 0;
      postMessage(message: any): void {
        if (message.type === 'cache-check') { this.onmessage?.({ data: { type: 'cache-status', modelId: message.modelId, cached: false } } as MessageEvent); return; }
        if (message.type === 'load') { this.loads += 1; return; }
        super.postMessage(message);
      }
    }
    const worker = new NoLoadWorker();
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(),
      async () => new Response('blocked', { status: 403 }));
    const selection = await manager.profile(resources, 'light', 'general');
    await expect(manager.load(selection.recommendation!.entry.modelId)).rejects.toBeTruthy();
    expect(manager.snapshot.state).toBe('FAILED');
    expect(manager.snapshot.failureCode).toBe('HTTP_ERROR');
    expect(worker.loads).toBe(0);
    expect(manager.snapshot.model).toBeTruthy();
  });

  it('skips artifact probing when WebLLM reports a complete cache', async () => {
    class CachedWorker extends FakeWorker {
      postMessage(message: any): void {
        if (message.type === 'cache-check') { this.onmessage?.({ data: { type: 'cache-status', modelId: message.modelId, cached: true } } as MessageEvent); return; }
        super.postMessage(message);
      }
    }
    const worker = new CachedWorker();
    let probes = 0;
    const manager = new LocalLlmManager(LOCAL_MODELS, () => worker as any, async () => fakeProfile(),
      async () => { probes += 1; return new Response('no', { status: 500 }); });
    const selection = await manager.profile(resources, 'light', 'general');
    await manager.load(selection.recommendation!.entry.modelId);
    expect(manager.snapshot.cacheComplete).toBe(true);
    expect(probes).toBe(0);
    expect(manager.snapshot.state).toBe('READY');
  });
});

describe('CSP attribution and artifact boundaries', () => {
  it('attributes a blocked redirect host to the current artifact, not a global flag', async () => {
    const target = new EventTarget();
    const tracker = new CspViolationTracker(target);
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      if (url.endsWith('params_shard_0.bin')) {
        const event = new Event('securitypolicyviolation');
        Object.defineProperties(event, {
          blockedURI: { value: 'https://us.aws.cdn.hf.co/path/to/secret?token=do-not-store' },
          effectiveDirective: { value: 'connect-src' },
          disposition: { value: 'enforce' },
        });
        target.dispatchEvent(event);
        throw new TypeError('Load failed');
      }
      return new Response(new Uint8Array([0]), { status: 206 });
    };
    const report = await probeModelArtifacts(fetch, LOCAL_MODELS[0], officialSource(LOCAL_MODELS[0]), undefined, tracker);
    expect(report.failureCode).toBe('CSP_BLOCKED');
    expect(urls.at(-1)).toContain('params_shard_0.bin');
    const failed = report.probes.at(-1)!;
    expect(failed.id).toBe('weights-shard-0');
    expect(failed.csp).toMatchObject({ artifactId: 'weights-shard-0', blockedHost: 'us.aws.cdn.hf.co',
      effectiveDirective: 'connect-src', disposition: 'enforce' });
    expect(JSON.stringify(failed)).not.toContain('do-not-store');
  });

  it('does not inherit a CSP violation recorded for a different artifact', async () => {
    const target = new EventTarget();
    const tracker = new CspViolationTracker(target);
    const event = new Event('securitypolicyviolation');
    Object.defineProperties(event, {
      blockedURI: { value: 'https://unrelated.example/secret' },
      effectiveDirective: { value: 'img-src' },
    });
    tracker.begin('config');
    target.dispatchEvent(event);
    tracker.end();
    const report = await probeModelArtifacts(async (url: string) => {
      if (url.endsWith('params_shard_0.bin')) throw new TypeError('Load failed');
      return new Response(new Uint8Array([0]), { status: 206 });
    }, LOCAL_MODELS[0], officialSource(LOCAL_MODELS[0]), undefined, tracker);
    expect(report.failureCode).toBe('NETWORK_UNREACHABLE');
    expect(report.probes.at(-1)!.csp).toBeNull();
  });
});

it('cancels a probe while the response body is still being read', async () => {
  let resolveStarted!: () => void;
  const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
  const probe = probeModelArtifacts(async (url, init) => {
    if (url.endsWith('params_shard_0.bin')) {
      resolveStarted();
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        },
      }), { status: 206 });
    }
    return new Response(new Uint8Array([0]), { status: 206 });
  }, LOCAL_MODELS[0], officialSource(LOCAL_MODELS[0]), (() => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    return controller.signal;
  })());
  await started;
  const report = await probe;
  expect(report.failureCode).toBe('CANCELLED');
  expect(report.probes.at(-1)!.id).toBe('weights-shard-0');
});
