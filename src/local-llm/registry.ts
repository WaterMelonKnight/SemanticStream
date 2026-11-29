import type { LocalModelEntry } from './types';

export const WEBLLM_RUNTIME_VERSION = '0.2.89';
export const WEBLLM_MODEL_VERSION = 'v0_2_87/base';
const MODEL_LIB = 'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/'
  + WEBLLM_MODEL_VERSION + '/';

const COMMON = {
  runtimeVersion: WEBLLM_RUNTIME_VERSION,
  modelVersion: WEBLLM_MODEL_VERSION,
  family: 'Qwen2.5-Instruct',
  contextWindowSize: 4096,
  lowResourceRequired: true,
  languages: ['zh', 'en'] as const,
  license: 'Apache-2.0',
  licenseUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct/blob/main/LICENSE',
  sourceUrl: 'https://huggingface.co/mlc-ai',
  taskCapabilities: ['summary', 'structured-events', 'decision', 'general'] as const,
  note: 'Text-only. WebLLM prebuilt q4f16_1/q4f32_1 MLC model. Download bytes measured from the locked Hugging Face model tree; VRAM is WebLLM published estimate, not live free memory.',
};

export const LOCAL_MODELS: readonly LocalModelEntry[] = [
  {
    ...COMMON,
    modelId: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/blob/main/LICENSE',
    tier: '0.5b',
    parametersBillions: 0.5,
    quantization: 'q4f16_1',
    requiredFeatures: ['shader-f16'],
    requiredLimits: { maxBufferSize: 1_073_741_824, maxStorageBufferBindingSize: 268_435_456 },
    estimatedVRAMBytes: 944.62 * 1024 * 1024,
    downloadBytes: 289_693_824,
    modelLibUrl: MODEL_LIB + 'Qwen2-0.5B-Instruct-q4f16_1_cs1k-webgpu.wasm',
    sourceUrl: 'https://huggingface.co/mlc-ai/Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
  },
  {
    ...COMMON,
    modelId: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    tier: '1.5b',
    parametersBillions: 1.5,
    quantization: 'q4f16_1',
    requiredFeatures: ['shader-f16'],
    requiredLimits: { maxBufferSize: 2_147_483_648, maxStorageBufferBindingSize: 536_870_912 },
    estimatedVRAMBytes: 1629.75 * 1024 * 1024,
    downloadBytes: 880_289_238,
    modelLibUrl: MODEL_LIB + 'Qwen2-1.5B-Instruct-q4f16_1_cs1k-webgpu.wasm',
    sourceUrl: 'https://huggingface.co/mlc-ai/Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
  },
  {
    ...COMMON,
    modelId: 'Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct/blob/main/LICENSE',
    tier: '0.5b',
    parametersBillions: 0.5,
    quantization: 'q4f32_1',
    requiredFeatures: [],
    requiredLimits: { maxBufferSize: 1_073_741_824, maxStorageBufferBindingSize: 268_435_456 },
    estimatedVRAMBytes: 1060.2 * 1024 * 1024,
    downloadBytes: 289_795_065,
    modelLibUrl: MODEL_LIB + 'Qwen2-0.5B-Instruct-q4f32_1_cs1k-webgpu.wasm',
    sourceUrl: 'https://huggingface.co/mlc-ai/Qwen2.5-0.5B-Instruct-q4f32_1-MLC',
  },
  {
    ...COMMON,
    modelId: 'Qwen2.5-1.5B-Instruct-q4f32_1-MLC',
    tier: '1.5b',
    parametersBillions: 1.5,
    quantization: 'q4f32_1',
    requiredFeatures: [],
    requiredLimits: { maxBufferSize: 2_147_483_648, maxStorageBufferBindingSize: 536_870_912 },
    estimatedVRAMBytes: 1888.97 * 1024 * 1024,
    downloadBytes: 880_412_341,
    modelLibUrl: MODEL_LIB + 'Qwen2-1.5B-Instruct-q4f32_1_cs1k-webgpu.wasm',
    sourceUrl: 'https://huggingface.co/mlc-ai/Qwen2.5-1.5B-Instruct-q4f32_1-MLC',
  },
];

export function modelById(modelId: string): LocalModelEntry | undefined {
  return LOCAL_MODELS.find((model) => model.modelId === modelId);
}
