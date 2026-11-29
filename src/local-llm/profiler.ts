import { LOCAL_MODELS } from './registry';
import type { DeviceProfile, DeviceResources, GpuLimits, GpuProfile, LocalModelEntry } from './types';

export interface GpuAdapterLike {
  readonly features: ReadonlySet<string>;
  readonly limits: Partial<GpuLimits>;
  readonly info?: { vendor?: string; architecture?: string; device?: string; description?: string };
  requestDevice(): Promise<GpuDeviceLike>;
}
export interface GpuDeviceLike {
  readonly features: ReadonlySet<string>;
  readonly limits: Partial<GpuLimits>;
  destroy?(): void;
}
export interface GpuLike {
  requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<GpuAdapterLike | null>;
}
export interface CacheLike {
  keys(): Promise<readonly Request[]>;
}
export interface CacheStorageLike {
  open(name: string): Promise<CacheLike>;
}
export interface ProfileEnvironment {
  readonly gpu: GpuLike | null;
  readonly deviceMemoryGb: number | null;
  readonly hardwareConcurrency: number | null;
  readonly storage: { usageBytes: number; quotaBytes: number } | null;
  readonly caches: CacheStorageLike | null;
  readonly resources: DeviceResources;
  readonly now: number;
  readonly models?: readonly LocalModelEntry[];
}

const CACHE_NAMES = ['webllm/model', 'webllm/config', 'webllm/wasm'] as const;

function emptyLimits(): GpuLimits {
  return { maxBufferSize: 0, maxStorageBufferBindingSize: 0 };
}

export async function profileDevice(env: ProfileEnvironment): Promise<DeviceProfile> {
  const webgpu = await profileGpu(env.gpu);
  const cachedModelIds = await cachedModels(env.caches, env.models ?? LOCAL_MODELS);
  return {
    webgpu,
    deviceMemoryGb: finitePositive(env.deviceMemoryGb),
    hardwareConcurrency: finitePositive(env.hardwareConcurrency),
    storage: env.storage && Number.isFinite(env.storage.quotaBytes) && env.storage.quotaBytes >= 0
      ? { usageBytes: Math.max(0, env.storage.usageBytes), quotaBytes: env.storage.quotaBytes } : null,
    resources: env.resources,
    cachedModelIds,
    profiledAtMs: env.now,
    note: 'local-only; no hardware fingerprint uploaded',
  };
}

async function profileGpu(gpu: GpuLike | null): Promise<GpuProfile> {
  if (!gpu) return { available: false, adapterAvailable: false, deviceAvailable: false, shaderF16: false,
    features: [], limits: emptyLimits(), adapterInfo: null, software: null, reason: 'navigator.gpu is unavailable' };
  let adapter: GpuAdapterLike | null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) adapter = await gpu.requestAdapter();
  }
  catch { return { available: false, adapterAvailable: false, deviceAvailable: false, shaderF16: false,
    features: [], limits: emptyLimits(), adapterInfo: null, software: null, reason: 'GPU adapter request failed' }; }
  if (!adapter) return { available: false, adapterAvailable: false, deviceAvailable: false, shaderF16: false,
    features: [], limits: emptyLimits(), adapterInfo: null, software: null, reason: 'No compatible GPU adapter' };
  let device: GpuDeviceLike;
  try { device = await adapter.requestDevice(); }
  catch { return { available: false, adapterAvailable: true, deviceAvailable: false, shaderF16: false,
    features: [...adapter.features], limits: normalizeLimits(adapter.limits), adapterInfo: adapterInfo(adapter), software: isSoftware(adapter), reason: 'GPU device request failed' }; }
  const features = new Set<string>([...adapter.features, ...device.features]);
  const limits = normalizeLimits({
    maxBufferSize: Math.max(adapter.limits.maxBufferSize ?? 0, device.limits.maxBufferSize ?? 0),
    maxStorageBufferBindingSize: Math.max(adapter.limits.maxStorageBufferBindingSize ?? 0,
      device.limits.maxStorageBufferBindingSize ?? 0),
  });
  const shaderF16 = features.has('shader-f16');
  try { device.destroy?.(); } catch { /* best-effort */ }
  return { available: true, adapterAvailable: true, deviceAvailable: true, shaderF16,
    features: [...features].sort(), limits, adapterInfo: adapterInfo(adapter), software: isSoftware(adapter),
    reason: shaderF16 ? undefined : 'shader-f16 feature is unavailable' };
}

function adapterInfo(adapter: GpuAdapterLike): { vendor: string; architecture: string; device: string; description: string } | null {
  const info = adapter.info;
  if (!info) return null;
  return { vendor: String(info.vendor ?? '').slice(0, 80), architecture: String(info.architecture ?? '').slice(0, 80),
    device: String(info.device ?? '').slice(0, 80), description: String(info.description ?? '').slice(0, 160) };
}

function isSoftware(adapter: GpuAdapterLike): boolean | null {
  const info = adapter.info;
  if (!info) return null;
  const text = [info.vendor, info.architecture, info.device, info.description].join(' ').toLowerCase();
  return /swiftshader|llvmpipe|software|microsoft basic render/.test(text) ? true : null;
}

function normalizeLimits(limits: Partial<GpuLimits>): GpuLimits {
  return {
    maxBufferSize: finitePositive(limits.maxBufferSize) ?? 0,
    maxStorageBufferBindingSize: finitePositive(limits.maxStorageBufferBindingSize) ?? 0,
  };
}

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

async function cachedModels(caches: CacheStorageLike | null, models: readonly LocalModelEntry[]): Promise<string[]> {
  if (!caches) return [];
  const found = new Set<string>();
  for (const name of CACHE_NAMES) {
    try {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const url = request.url;
        for (const model of models) {
          if (url.includes(model.modelId) || url.includes(model.sourceUrl.replace('https://huggingface.co/', ''))) {
            found.add(model.modelId);
          }
        }
      }
    } catch { /* one cache may be unavailable */ }
  }
  return [...found];
}

/** Browser wrapper. It never uploads the profile; it only reads local APIs. */
export async function profileBrowser(resources: DeviceResources, models?: readonly LocalModelEntry[]): Promise<DeviceProfile> {
  const nav = navigator as Navigator & { gpu?: GpuLike; deviceMemory?: number };
  let storage: { usageBytes: number; quotaBytes: number } | null = null;
  try {
    const estimate = await navigator.storage.estimate();
    storage = { usageBytes: estimate.usage ?? 0, quotaBytes: estimate.quota ?? 0 };
  } catch { /* unknown */ }
  return profileDevice({
    gpu: nav.gpu ?? null,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    hardwareConcurrency: typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : null,
    storage,
    caches: typeof caches === 'undefined' ? null : caches,
    resources,
    now: performance.now(),
    models,
  });
}
