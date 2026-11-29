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

### Device buffer minimums

The 0.5B registry entries use WebLLM's documented low-resource fallback minimums (256 MiB `maxBufferSize`, 128 MiB `maxStorageBufferBindingSize`) rather than the published VRAM estimate as a hard display limit. This lets a browser such as Chrome on the Redmi 22081212C (1 GiB buffer, 128 MiB storage-buffer limit) attempt the q4f32 0.5B model. The VRAM field remains a WebLLM estimate, not a free-memory claim. A device that passes these limits can still fail during GPU initialization or calibration; those are reported separately.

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

## Artifact delivery and diagnostics (Phase 4I-L follow-up)

### Explicit resource configuration

The worker now passes an explicit `AppConfig` to `CreateMLCEngine`:

- the locked `prebuiltAppConfig` record is cloned for the selected model;
- `ModelRecord.model` is replaced with the resolved model base URL;
- `ModelRecord.model_lib` is replaced with the explicit locked Wasm library URL;
- the same `AppConfig` is used for `hasModelInCache` and `deleteModelAllInfoInCache`.

This prevents a recommended model from silently loading a different built-in library and gives the UI/worker one source of truth. The official mode uses the registry's `sourceUrl` / `modelLibUrl`. A `localStaticSource(base, lib)` API is available for operator-hosted official files; it requires the files under a `.../resolve/main/` path and is not an open URL proxy or mirror. The optional UI accepts only same-origin URLs. The locked WebLLM registry does not publish per-file cryptographic hashes, so this implementation does not fabricate an SRI/hash claim; it checks pinned model IDs/version, exact download byte counts, HTTPS official origins, and WebLLM's own cache behavior. An operator using local static files must verify their provenance and hashes out of band.

### Small probes before download

`probeModelArtifacts()` performs only `Range: bytes=0-0` GETs, with an 8 s timeout per request, against:

1. `mlc-chat-config.json`
2. `tokenizer.json`
3. `ndarray-cache.json`
4. `params_shard_0.bin`
5. the model-library Wasm URL

It records HTTP status, final redirect URL, checked bytes, and one of `NETWORK_UNREACHABLE`, `CSP_BLOCKED`, `CORS_BLOCKED`, `HTTP_ERROR`, `ARTIFACT_MISSING`, `CANCELLED`, or `UNKNOWN`. It stops at the first failure. The UI prints the failed artifact URL/domain and status. No full weight download starts if a small probe fails.

The worker first asks `hasModelInCache` with the explicit appConfig. A complete official cache skips network probing and goes straight to initialization; a partial cache is not treated as complete, because only the official cache API decides that. Clear cache calls the official cache API before falling back to deleting known WebLLM cache names. Worker/cache messages are fenced by a load generation; an unload cannot be followed by a late calibration setting `READY`.

### Observed blocker in the current environment

The environment has DNS poisoning/filtering rather than an application/CORS/CSP failure:

| Check | Result |
| --- | --- |
| `huggingface.co` DNS | returned `199.16.158.12` and IPv6 `2a03:2880:...:face:b00c...`, not a Hugging Face address |
| official config/tokenizer/manifest/shard | connection timeout; browser `net::ERR_CONNECTION_TIMED_OUT` / artifact probe timeout |
| `raw.githubusercontent.com` Wasm | connection reset by peer |
| DoH (`cloudflare-dns.com`, `dns.google`) | reset/timeout; cannot repair DNS from the page |
| browser local preview | no CSP on the Vite preview; failure happened before CORS/CSP could be evaluated |
| Cloudflare Agent CSP | official origins plus `*.xethub.hf.co` allowlisted; no global `*` |
| WebGPU | SwiftShader adapter/device created; `adapter.info.architecture = swiftshader`; **software**, not hardware proof |
| minimal WebGPU compute | failed with `A valid external Instance reference no longer exists`; therefore even the software device is not acceptance evidence for model compute |
| storage | no model files written; cache remained empty |
| GPU OOM | not reached |

`hf-mirror.com` is reachable from this network but is **not** used by the application: it is not the official locked source, and using it would require a separate license/integrity/authorization decision. No redirect target could be observed because the official request never connected; the CSP nevertheless includes the narrow `cdn-lfs.huggingface.co` coverage via `*.huggingface.co` and the Xet bridge via `*.xethub.hf.co`.

### Real inference status

- Device profile: **PASS** for adapter/device creation and explicit software detection.
- Model recommendation: **PASS** for the q4f32 0.5B fallback.
- Explicit download consent: **PASS** in UI.
- Full model download/load: **NOT_TESTED** (network unreachable).
- Streaming generation: **NOT_TESTED**.
- Five calibrations: **NOT_TESTED**.
- Agent text path, detector→local LLM path, interruption/unload lifecycle and cached reload with a real model: **NOT_TESTED**.
- No model-quality claim is made.

### Real-device checks (Redmi 22081212C)

- Xiaomi browser (default): Agent page loaded on the Cloudflare branch preview; `Check device` returned **adapter: no / device: no**, so no recommendation or download was offered. This is reported as **UNSUPPORTED** for that browser, not as a model failure.
- Chrome (`com.android.chrome`) was installed, but the Android app-launch permission dialog could not be accepted through DSH's system-page boundary. Chrome WebGPU and local model execution on the Redmi are **NOT_TESTED**.
- Directly opening the official `mlc-chat-config.json` on the phone did not produce readable page content; no redirect or HTTP status could be observed. This is consistent with the same unreachable official network, but it is not counted as a successful fetch.
- iPhone Safari: **NOT_TESTED** (no iPhone available).

## iPhone artifact redirect CSP fix

The iPhone failure occurred after the config/tokenizer/manifest probes and at `weights-shard-0`, which is where Hugging Face redirects large LFS files away from `huggingface.co`.

Hugging Face's current firewall/proxy allowlist (models-downloading) documents that redirects may target:

- `cas-server.xethub.hf.co`, `cas-server.xethub-eu.hf.co`
- `transfer.xethub.hf.co`, `transfer.xethub-eu.hf.co`
- `us.aws.cdn.hf.co`, `us.gcp.cdn.hf.co`
- `cdn-lfs-us-1.hf.co`, `cdn-lfs-eu-1.hf.co`
- legacy `cdn-lfs.hf.co`, `cas-bridge.xethub.hf.co` / EU
- `huggingface.co` and existing `*.huggingface.co`

The previous Agent CSP only had `huggingface.co`, `*.huggingface.co`, `*.xethub.hf.co` and `raw.githubusercontent.com`. It did not cover the two-label `us.aws.cdn.hf.co` / `us.gcp.cdn.hf.co`, the `xethub-eu` sibling, or `cdn-lfs-us-1.hf.co` / `cdn-lfs-eu-1.hf.co`. That exactly matches a weights-only redirect failure. The Agent CSP now lists these exact current/legacy hosts (no `connect-src *`); the same list is used by the Node Gateway's Agent CSP and `public/_headers`. Perception and all other pages are unchanged.

### Diagnostic and probe lifecycle

- `securitypolicyviolation` is attributed to the **current artifact ID** and records only `blockedURI` hostname, `effectiveDirective` and disposition. It is not a global boolean; an unrelated violation cannot make a network failure look like a CSP failure.
- The worker also reports its own CSP violations, scoped to `worker-fetch`.
- The probe's 8 s timeout and external abort now cover both response headers and the body read, not just the initial fetch. A stalled weight shard is cancelled as a probe timeout, not left hanging.
- Artifact errors keep the full URL in the local diagnostic (the blocked CSP field stores hostname only, never query/path).

An iPhone retest is still needed to confirm the exact redirected host now succeeds; if another host appears, the UI will show the blocked hostname/directive and artifact ID rather than a generic `CSP_BLOCKED`.

### Redmi 22081212C / Chrome check (2026-11-29)

- Chrome exposed a real WebGPU adapter/device: `adapter yes`, `device yes`, `shader-f16 no`.
- Limits: `maxBufferSize` 1.00 GiB, `maxStorageBufferBindingSize` **128.0 MiB**, deviceMemory 8 GB, storage quota 134.16 GiB.
- The 0.5B required limits were aligned with WebLLM's runtime fallback minimums (256 MiB buffer / 128 MiB storage buffer), so the selector recommended **Qwen2.5-0.5B-Instruct-q4f32_1-MLC** instead of rejecting the device.
- Download was explicitly confirmed, but the **first artifact probe** (`mlc-chat-config.json` on `huggingface.co`) failed after 8 s as **NETWORK_UNREACHABLE**. There was no CSP violation and no model file/cache write. This is a Redmi network reachability limitation, not a CSP or GPU failure.
- Therefore **Redmi model download/initialization/calibration remains NOT_TESTED**; no full weights were downloaded on the Redmi.
- The iPhone had already cached 277.4 MiB and loaded the 0.5B q4f16 model; it still needs completed calibration and a real generation test before being called verified.
