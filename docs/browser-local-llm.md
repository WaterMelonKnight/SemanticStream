# Browser local LLM (Phase 4I-L)

This is an opt-in, browser-only text provider for the Integrated Agent. It does not call a paid API, does not send scene images, and does not download a model or load the large runtime until the user explicitly confirms.

## Runtime and verified model registry

Locked runtime: **`@mlc-ai/web-llm@0.2.89`** (Apache-2.0). The package's compatible prebuilt model version is **`v0_2_87/base`**.

The first registry tier uses Qwen2.5 Instruct models, which support Chinese and English and have upstream **Apache-2.0** licenses:

| WebLLM model id | Parameters | Quantization | Published VRAM estimate | Download bytes (HF tree) | Context | Required features | License |
| --- | ---: | --- | ---: | ---: | ---: | --- | --- |
| `Qwen2.5-0.5B-Instruct-q4f16_1-MLC` | 0.5B | q4f16_1 | 944.62 MB | 289,693,824 | 4096 | `shader-f16` | Apache-2.0 |
| `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` | 1.5B | q4f16_1 | 1629.75 MB | 880,289,238 | 4096 | `shader-f16` | Apache-2.0 |
| `Qwen2.5-0.5B-Instruct-q4f32_1-MLC` | 0.5B | q4f32_1 | 1060.20 MB | 289,795,065 | 4096 | — | Apache-2.0 |
| `Qwen2.5-1.5B-Instruct-q4f32_1-MLC` | 1.5B | q4f32_1 | 1888.97 MB | 880,412,341 | 4096 | — | Apache-2.0 |

- Download sizes are measured from the official Hugging Face model repository file tree, not inferred from the parameter count.
- VRAM numbers are WebLLM's published `vram_required_MB` estimates, not live free-memory measurements.
- The q4f32 entries are fallback candidates for devices without `shader-f16`; they are not claimed to be as fast or as small.
- The model weights are **not committed or mirrored** in this repository. The runtime fetches the official WebLLM model libraries and Hugging Face model repositories after consent.

### Candidate vs actually run

The model entries are **implemented and unit-tested candidates**. A desktop Chromium run with SwiftShader exposed a real WebGPU adapter/device, but no `shader-f16`; the selector correctly chose the 0.5B q4f32 fallback. Its model download from `huggingface.co` **timed out** in this network, so no model was initialized and no calibration or inference was run. Desktop/phone model inference and model-quality calibration are therefore **NOT_TESTED / FAILED at network fetch**, not "verified". The registry is not evidence that a particular phone can run the model; only the device profile and a real load can establish that.

Observed profile in that desktop attempt: adapter yes, device yes, `shader-f16` no, `maxBufferSize` 1 GiB, `maxStorageBufferBindingSize` 1 GiB, deviceMemory 8 GB, storage quota 10 GiB. The q4f32 0.5B candidate was recommended; the subsequent `mlc-chat-config.json` request failed with `net::ERR_CONNECTION_TIMED_OUT`.

## Lazy loading and CSP

- The Agent page does not import WebLLM into its main bundle. The WebLLM worker is emitted separately (about 6.1 MB uncompressed in the current build) and is instantiated only by the explicit load action.
- No model weights are loaded before download confirmation.
- `/agent` and `/agent.html` connect-src allow only the official WebLLM fetches: `huggingface.co`, `*.huggingface.co`, and `raw.githubusercontent.com` in addition to the existing storage origin. `/perception*` keeps its previous CSP.
- Worker scripts remain same-origin (`worker-src 'self' blob:`); no security policy is weakened for diagnostic pages.

## Device profiler

`DeviceProfiler` reads, locally:

- actual `navigator.gpu.requestAdapter()` and `requestDevice()` success;
- device/adapter features (including `shader-f16`);
- `maxBufferSize` and `maxStorageBufferBindingSize`;
- optional `navigator.deviceMemory` (missing => unknown);
- `hardwareConcurrency`;
- `navigator.storage.estimate()` usage/quota;
- active detector/camera/local-model resources and buffered frames;
- WebLLM cache entries for known models.

It does not read UA/model strings to assert GPU performance, and it does not report free VRAM, live memory, temperature or power. The profile is only held in page memory; it is never uploaded.

## Model selector

`selectModels()` is DOM-free and deterministic:

1. Hard filters: actual WebGPU adapter/device, required features, buffer limits; known download size + storage headroom; task capability.
2. Ranking: cached model, light/balanced preference, tier/resource demand, task type, optional measured speed/quality.
3. Unknown device memory/storage/download size produces risks and medium confidence; it does not fabricate capacity.
4. Manual override chooses a requested model only if it passed the same hard filters.

No runtime multi-model routing is implemented; this is deployment-time selection only.

## Deployment state machine

```
IDLE -> PROFILING -> RECOMMENDED -> DOWNLOADING -> INITIALIZING -> CALIBRATING -> READY
                                      |               |              |
                                      +---------- CANCELLED / FAILED
READY -> UNLOADING -> IDLE
```

- User confirmation is required before `load()`.
- Download progress comes from WebLLM's init progress callback; actual download bytes for the four registry entries are shown before confirmation; runtime cache usage is observed via `storage.estimate()`.
- Cancellation terminates the worker, which is also the conservative way to stop in-progress network/GPU work. Partial caches may remain until Clear cache.
- Only one local model/worker instance is allowed. Switching calls unload/terminate first; background unloads the local model and cancels pending generation.
- Failure leaves the compatible model list available so the user can choose a smaller model; it never automatically falls back to a paid provider.
- Calibration failure leaves `READY` but `verified: false`; the UI does not apply the local provider in that state.

## Calibration and provider

After initialization, the manager runs five short, bounded checks:

1. Chinese comprehension.
2. English comprehension.
3. Structured semantic-event summary.
4. Temporary loss/expiry versus physical removal.
5. Compact structured decision JSON.

Each check records latency, first-text latency, known token usage, output and pass/fail. `verified` is true only when all five pass. This is a basic smoke/behavior check, **not** a claim of general model quality or semantic-decision suitability.

`LocalInferenceProvider` adapts the manager to the existing `InferenceProvider` contract used by `AgentSession`/`InferenceScheduler`:

- single concurrency, `maxConcurrency: 1`;
- bounded context = the Agent scheduler's existing `task.context.messages` (already bounded text; no image);
- streaming partials and abort/cancel;
- terminal only from the worker's confirmed terminal; cancel sends `interruptGenerate()` and a 10 s failure path terminates the worker;
- no cloud API fee claim; runtime reports local source and "usage reported or unknown".

Metrics include download/load time, first-text latency, generation tokens/s only when usage is actually reported, known input/output tokens, errors, cache usage, and profile features/limits.

## Verification status

Unit tests cover:

- no WebGPU, no adapter, adapter without device, missing `shader-f16`, limits and cache detection;
- unknown memory/storage, storage hard-blocking, cached and light/balanced selection, manual override constraints;
- deployment state transitions, cancel, unload, load failure, unverified calibration, single-concurrency generation and cancellation;
- Agent-scoped CSP vs Perception CSP.

Real WebGPU inference, model initialization/calibration, device-loss, iPhone Safari and Redmi local-model execution remain **NOT_TESTED** in this environment. The only real WebGPU attempt failed at the official Hugging Face network fetch, not at a fabricated compatibility claim. No paid API or cloud LLM was used.
