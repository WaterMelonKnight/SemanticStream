import type { ArtifactProbeReport } from './artifacts';

export type LocalModelTier = '0.5b' | '1.5b';
export type LocalPreference = 'light' | 'balanced';
export type LocalTaskKind = 'summary' | 'structured-events' | 'decision' | 'general';
export type LocalAvailability = 'available' | 'blocked' | 'unknown';

export interface GpuLimits {
  readonly maxBufferSize: number;
  readonly maxStorageBufferBindingSize: number;
}

export interface GpuAdapterInfo {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
}

export interface GpuProfile {
  readonly available: boolean;
  readonly adapterAvailable: boolean;
  readonly deviceAvailable: boolean;
  readonly shaderF16: boolean;
  readonly features: readonly string[];
  readonly limits: GpuLimits;
  readonly adapterInfo: GpuAdapterInfo | null;
  readonly software: boolean | null;
  readonly reason?: string;
}

export interface DeviceResources {
  readonly detectorActive: boolean;
  readonly cameraActive: boolean;
  readonly localModelActive: boolean;
  readonly bufferedFrames: number | null;
}

export interface DeviceProfile {
  readonly webgpu: GpuProfile;
  readonly deviceMemoryGb: number | null;
  readonly hardwareConcurrency: number | null;
  readonly storage: { readonly usageBytes: number; readonly quotaBytes: number } | null;
  readonly resources: DeviceResources;
  readonly cachedModelIds: readonly string[];
  readonly profiledAtMs: number;
  readonly note: 'local-only; no hardware fingerprint uploaded';
}

export interface LocalModelEntry {
  readonly modelId: string;
  readonly modelVersion: string;
  readonly runtimeVersion: string;
  readonly tier: LocalModelTier;
  readonly family: string;
  readonly parametersBillions: number;
  readonly quantization: string;
  readonly requiredFeatures: readonly string[];
  readonly requiredLimits: GpuLimits;
  /** WebLLM's published vram_required_MB, not a live free-memory measurement. */
  readonly estimatedVRAMBytes: number;
  /** Null means the locked WebLLM registry does not publish a download size. */
  readonly downloadBytes: number | null;
  readonly contextWindowSize: number;
  readonly lowResourceRequired: boolean;
  readonly languages: readonly ('zh' | 'en')[];
  readonly license: string;
  readonly licenseUrl: string;
  readonly sourceUrl: string;
  readonly modelLibUrl: string;
  readonly taskCapabilities: readonly LocalTaskKind[];
  readonly note: string;
}

export interface ModelRecommendation {
  readonly entry: LocalModelEntry;
  readonly compatible: boolean;
  readonly confidence: 'high' | 'medium' | 'low';
  readonly reasons: readonly string[];
  readonly risks: readonly string[];
}

export interface SelectionResult {
  readonly recommendation: ModelRecommendation | null;
  readonly compatible: readonly ModelRecommendation[];
  readonly blocked: readonly ModelRecommendation[];
  readonly preference: LocalPreference;
  readonly task: LocalTaskKind;
}

export type DeploymentState =
  | 'IDLE' | 'PROFILING' | 'RECOMMENDED' | 'PROBING' | 'DOWNLOADING' | 'INITIALIZING'
  | 'CALIBRATING' | 'READY' | 'CANCELLED' | 'FAILED' | 'UNLOADING';

export interface DeploymentProgress {
  readonly fraction: number;
  readonly text: string;
  readonly downloadedBytes: number | null;
}

export interface CalibrationCheck {
  readonly id: string;
  readonly language: 'zh' | 'en' | 'structured';
  readonly prompt: string;
  readonly expected: string;
  readonly output: string;
  readonly passed: boolean;
  readonly latencyMs: number;
  readonly firstTextMs: number | null;
  readonly tokens: number | null;
}

export interface CalibrationReport {
  readonly verified: boolean;
  readonly checks: readonly CalibrationCheck[];
  readonly passed: number;
  readonly total: number;
  readonly medianFirstTextMs: number | null;
  readonly tokensPerSecond: number | null;
  readonly completedAtMs: number;
  readonly failureReason?: string;
}

export interface LocalModelMetrics {
  readonly downloadMs: number | null;
  readonly loadMs: number | null;
  readonly firstTextMs: number | null;
  readonly generationTokensPerSecond: number | null;
  readonly lastRequestMs: number | null;
  readonly knownInputTokens: number;
  readonly knownOutputTokens: number;
  readonly cacheUsageBytes: number | null;
  readonly errors: number;
}

export interface LocalDeploymentSnapshot {
  readonly state: DeploymentState;
  readonly model: LocalModelEntry | null;
  readonly progress: DeploymentProgress | null;
  readonly calibration: CalibrationReport | null;
  readonly metrics: LocalModelMetrics;
  readonly error: string | null;
  readonly failureCode: string | null;
  readonly probe: ArtifactProbeReport | null;
  readonly cacheCleared: boolean;
  readonly cacheComplete: boolean;
  readonly stalled: boolean;
}

export interface LocalEngineMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LocalGenerationRequest {
  readonly requestId: string;
  readonly messages: readonly LocalEngineMessage[];
  readonly maxTokens: number;
  readonly temperature: number;
}

export interface LocalGenerationChunk {
  readonly requestId: string;
  readonly text: string;
}

export interface LocalGenerationTerminal {
  readonly requestId: string;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly firstTextMs: number | null;
  readonly totalMs: number;
  readonly tokensPerSecond: number | null;
  readonly error?: string;
}
