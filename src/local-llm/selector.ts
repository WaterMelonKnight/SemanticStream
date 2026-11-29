import type {
  DeviceProfile, LocalModelEntry, LocalModelTier, LocalPreference, LocalTaskKind, ModelRecommendation, SelectionResult,
} from './types';

export interface SelectorOptions {
  readonly preference: LocalPreference;
  readonly task: LocalTaskKind;
  readonly requestedModelId?: string;
  /** Optional user-observed values. Never synthesized from a device label. */
  readonly measured?: Readonly<Record<string, { readonly speed?: number; readonly quality?: number }>>;
}

const TIER_SCORE: Record<LocalModelTier, number> = { '0.5b': 0.35, '1.5b': 0.15 };

export function selectModels(
  profile: DeviceProfile,
  models: readonly LocalModelEntry[],
  options: SelectorOptions,
): SelectionResult {
  const compatible: ModelRecommendation[] = [];
  const blocked: ModelRecommendation[] = [];
  for (const entry of models) {
    const assessment = assess(profile, entry, options);
    if (assessment.compatible) compatible.push(assessment); else blocked.push(assessment);
  }
  compatible.sort((left, right) => score(profile, right, options) - score(profile, left, options)
    || left.entry.estimatedVRAMBytes - right.entry.estimatedVRAMBytes
    || left.entry.modelId.localeCompare(right.entry.modelId));
  let recommendation: ModelRecommendation | null = compatible[0] ?? null;
  if (options.requestedModelId) {
    recommendation = compatible.find((item) => item.entry.modelId === options.requestedModelId) ?? null;
  }
  return { recommendation, compatible, blocked, preference: options.preference, task: options.task };
}

function assess(profile: DeviceProfile, entry: LocalModelEntry, options: SelectorOptions): ModelRecommendation {
  const reasons: string[] = [];
  const risks: string[] = [];
  let hardBlocked = false;
  if (!profile.webgpu.available) {
    hardBlocked = true;
    reasons.push(profile.webgpu.reason ?? 'WebGPU adapter/device is unavailable');
  }
  for (const feature of entry.requiredFeatures) {
    if (!profile.webgpu.features.includes(feature)) {
      hardBlocked = true;
      reasons.push('Missing GPU feature: ' + feature);
    }
  }
  if (profile.webgpu.limits.maxBufferSize < entry.requiredLimits.maxBufferSize) {
    hardBlocked = true;
    reasons.push('maxBufferSize below model requirement');
  }
  if (profile.webgpu.limits.maxStorageBufferBindingSize < entry.requiredLimits.maxStorageBufferBindingSize) {
    hardBlocked = true;
    reasons.push('maxStorageBufferBindingSize below model requirement');
  }
  if (profile.storage && entry.downloadBytes !== null) {
    const required = entry.downloadBytes + 64 * 1024 * 1024;
    if (profile.storage.quotaBytes - profile.storage.usageBytes < required) {
      hardBlocked = true;
      reasons.push('Browser storage quota is below the model download + headroom');
    }
  } else {
    risks.push('Model download size is not published by the locked WebLLM registry; storage fit is unverified');
  }
  const cached = profile.cachedModelIds.includes(entry.modelId);
  if (cached) reasons.push('Model artifacts already present in WebLLM cache');
  else risks.push('Model artifacts are not currently cached');
  if (profile.deviceMemoryGb !== null && profile.deviceMemoryGb <= 4 && entry.tier === '1.5b') {
    risks.push('deviceMemory is reported as <= 4 GB; 1.5B may be tight, but this is not a live free-memory measurement');
  }
  if (profile.deviceMemoryGb === null) risks.push('deviceMemory unknown');
  if (entry.estimatedVRAMBytes > 1_500 * 1024 * 1024) risks.push('WebLLM estimated VRAM exceeds 1.5 GB');
  if (options.task === 'decision' && !entry.taskCapabilities.includes('decision')) {
    hardBlocked = true;
    reasons.push('Model is not registered for structured decision output');
  }
  if (hardBlocked) {
    return { entry, compatible: false, confidence: 'high', reasons, risks };
  }
  reasons.push((options.preference === 'light' ? 'Light mode favors the smallest compatible model' : 'Balanced mode allows the larger tier')
    + ' (' + entry.tier + ')');
  if (entry.requiredFeatures.includes('shader-f16')) reasons.push('Uses FP16 prebuilt artifacts');
  const unknown = profile.deviceMemoryGb === null || profile.storage === null || entry.downloadBytes === null;
  return {
    entry, compatible: true,
    confidence: unknown ? 'medium' : profile.hardwareConcurrency !== null && profile.hardwareConcurrency >= 4 ? 'high' : 'low',
    reasons, risks,
  };
}

function score(profile: DeviceProfile, item: ModelRecommendation, options: SelectorOptions): number {
  const entry = item.entry;
  let value = TIER_SCORE[entry.tier];
  if (profile.cachedModelIds.includes(entry.modelId)) value += 0.4;
  if (options.preference === 'balanced' && entry.tier === '1.5b') value += 0.2;
  if (options.task === 'structured-events' || options.task === 'decision') value += entry.tier === '1.5b' ? 0.1 : 0;
  if (entry.quantization === 'q4f16_1') value += 0.05;
  const measured = options.measured?.[entry.modelId];
  if (measured?.speed !== undefined) value += Math.min(0.3, measured.speed / 100);
  if (measured?.quality !== undefined) value += Math.min(0.3, measured.quality);
  if (profile.deviceMemoryGb !== null && profile.deviceMemoryGb <= 4 && entry.tier === '1.5b') value -= 0.3;
  return value;
}
