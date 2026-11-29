# SemanticStream

**Less data. More understanding.**

SemanticStream is adaptive context streaming infrastructure for real-time AI agents. It selects context from a continuous stream under constrained bandwidth and compute. Phase 0 built a procedural visual loop. Phase 1A added local video. Phase 1B added deterministic budget-aware event evaluation. Phase 2 added a bounded history buffer and active retrieval. Phase 3A adds a task-aware, pluggable decision boundary. Phase 3R hardens session lifetimes, resource admission and replay while keeping the browser demo local. Phase 4P.1 adds an opt-in lightweight visual-perception experiment. Phase 4O adds a bounded runtime observability protocol and a gateway cost dashboard. Phase 4P.2 adds deterministic object tracking, a bounded object state index and semantic perception events. Phase 4I-L adds an opt-in browser-local WebLLM adapter with device profiling, model selection, deployment, calibration and AgentProvider integration. See the [Phase 3R audit](docs/architecture-audit-phase3r.md) and [runtime architecture](docs/runtime-architecture-v2.md).

The static demo runs locally in the browser and the benchmarks run in Node.js. Selected videos are read through local Object URLs. Phase 4A+1 adds an opt-in, text-only streaming gateway. Media stays local in both modes.

## Run locally

Use Node.js 24 and npm.

```sh
npm ci
npm run dev
```

`npm run dev` prepares the self-hosted MediaPipe Wasm files from `node_modules`; `npm run build` does the same before emitting the static build. The Wasm assets are generated and ignored by git.

The live demo compares a fixed sampler with a configurable adaptive sampler:

- **Global RGB** — the Phase 0 `meanRgbDifference` baseline.
- **Local blocks** — a configurable block-local detector.
- **Hybrid** — global change OR local blocked change.

Both branches use 125 ms minimum delivery spacing, a 1.5 s silence refresh, and the configured rolling five-second frame cap. The adaptive branch is the agent under test: its real-time deliveries go through the shared ex-ante admission gate and are recorded with the retrieval ledger. The fixed branch is the side-by-side comparison baseline.

## Integrated Agent Lab

Run Vite and open `/agent.html`. Trigger a system monitor event for a repeatable Mock demo. For visual tracking, load a local video or explicitly start the camera, enable the detector, and apply an Object Watch or Region Watch task. The Lab links detector observations, semantic decisions, evidence lookup and streaming output through one session. Camera, detector download and text Gateway access are opt-in. The picture stays local.

Run `npm run benchmark:integrated` for the deterministic fixture comparison. The original sampling, perception and inference pages remain available for diagnosis. [Agent architecture and runbook](docs/integrated-agent-runtime.md)

## Live Vision Runtime Lab

Open **Live Vision Runtime Lab** from the visual demo or go to `/runtime.html` after starting Vite. Trigger a routine load change or a critical replica anomaly in the synthetic system monitor. Send a text turn during generation or interrupt an in-flight response. Select **Ignore cancel · unknown usage** to see output stop while an upstream slot drains and the token reservation becomes provisional. Use a recent frame sequence to retrieve a thumbnail through the visual budget.

Choose **Serial FIFO**, **Concurrent FIFO**, or **SemanticStream** with one or two slots. Both policies use the same resource caps. Switch policies at the same slot count to compare scheduling and switch slot counts within a policy to compare concurrency. Reload for a fresh cumulative budget. Timeline entries distinguish known simulated monitor events from pixel-change candidates. Camera access requires permission and HTTPS or localhost. Camera and local video stay in the browser.

Run `npm run benchmark:runtime` for the deterministic Node.js experiment. It exercises priority, queue pressure, dependencies, deadlines and ignored cancellation with a scripted provider. The published latencies measure this simulation. [Replay results](benchmarks/results/phase4a-runtime.md)

## Opt-in streaming text model

The Lab defaults to Mock. The local Node gateway supports the documented DeepSeek and OpenAI Chat Completions stream profiles; it also serves the three built pages, including the optional local perception experiment, behind an explicit static allowlist and page-specific CSP. Build with `npm run build`, configure the server credentials and spending controls, then run `npm run gateway`. On the gateway-served Lab, enter the separate local access token to enable real mode. Only explicitly submitted user text and triggered synthetic monitor events can make billable requests.

Run `npm run gateway:fixture` to compare FIFO and SemanticStream over local SSE with zero paid calls. For a live smoke test, configure the gateway and explicitly launch `SS_RUN_REAL_SMOKE=YES npm run gateway:smoke`. Use `-- --compare` to run both strategies at the same model, capacity and limits. [Setup, limits and deployment assessment](docs/real-streaming-provider.md)


## Lightweight visual perception (Phase 4P.1)

Open `/perception.html` for an independent experiment that turns a camera or local video into structured object observations. It reuses the existing `CameraSource` and `VideoSource` adapters and does not change the runtime scheduler, provider, or runtime lab.

- The real detector is **off by default**. Click **Enable model** to download EfficientDet-Lite0 int8 (~4.60 MB) and use the self-hosted MediaPipe Wasm runtime.
- Inference runs in a module Web Worker on a 320 × 320 letterboxed input, never the 96 × 54 sampler thumbnail.
- One request is in flight and at most one latest request is pending. Older pending frames are dropped and counted.
- Fixed detection runs at 2–5 FPS. Adaptive detection combines a change probe with a periodic floor; it never relies only on frame difference.
- Structured observations include session, frame sequence, capture/submission/completion time, category, score, source-pixel box, detector/model version, and an evidence reference.
- Source switch, video load/seek/restart, camera stop, model unload, worker failure, and page exit invalidate sessions and reject late results.
- The live benchmark compares fixed vs adaptive scheduling for 2 × 8 s and reports load time, bytes, P50/P95 inference, batches, effective FPS, drops, stale results, and long tasks. It reports **no accuracy** because there is no labeled dataset.

The model/runtime licenses, exact versions, sizes, sources, CSP and deployment limits are in [docs/visual-perception-licenses.md](docs/visual-perception-licenses.md). Architecture, lifecycle, metrics definitions, and the future tracking/Object State Index design are in [docs/visual-perception.md](docs/visual-perception.md). Observed one-run browser numbers and device gaps are in [docs/visual-perception-results.md](docs/visual-perception-results.md).

## Object tracking and semantic events (Phase 4P.2)

The Perception Lab now has an opt-in **Track objects & semantic events** mode. It adds stable page/session track IDs, track states, bounded object history, a semantic event timeline, selected-object evidence status, and an exportable object-index JSON view. Tracking is deterministic tracking-by-detection (IoU + normalized center distance + time gate); it is image-coordinate-only, has no camera-motion compensation, and does not claim ReID or long-term identity.

Only valid detection batches can age or expire tracks. Skipped/failed detection batches cannot make an object disappear. The state index and event log are bounded and session-scoped, evict expired-first and remove evicted histories; expired objects are not re-ingested. Event timestamps use detection completion while capture time is retained separately; session changes require explicit reset; evidence distinguishes unavailable, expired and wrong-session. No image cache is shared between Perception Lab and Runtime Lab, so evidence is unavailable unless a future resolver is attached.

Run the deterministic synthetic benchmark with `npm run benchmark:tracking`. See [object tracking and semantic events](docs/object-tracking-events.md) for the state machine, event rules, Phase 4I contracts and limitations.

## Browser local LLM (Phase 4I-L)

The Integrated Agent has an opt-in **Browser local LLM** panel. It profiles actual WebGPU adapter/device capability and limits, recommends a verified Qwen2.5 0.5B/1.5B MLC model, requires explicit confirmation before download, runs initialization progress/cancel/unload/cache controls, calibrates the model with bounded Chinese/English/structured-event tasks, and only then can bind it as the Agent's text provider. The main agent bundle does not load WebLLM; the worker is lazy. No model weights are committed. Real WebGPU execution requires a capable desktop/browser and remains NOT_TESTED in the current verification environment; the current network cannot reach official Hugging Face/raw.githubusercontent artifacts. On the Redmi 22081212C, the Xiaomi browser reported no WebGPU adapter; Chrome was not tested because the app-launch permission could not be accepted through DSH. See [browser local LLM](docs/browser-local-llm.md).

Cloud browser-local mode has **no cloud API fee**, but network, storage and power costs are not zero.

## Runtime observability and cost dashboard (Phase 4O)

The Live Vision Runtime Lab is the local Control Center for scheduler, model, visual cache and gateway-cost telemetry.

- Bounded, page-scoped `TelemetryHub`: counter/gauge/histogram/structured events, source labels (`mock`, `fixture`, `real`, `unavailable`), session/task/request/provider IDs, and bounded time series.
- Cost panel uses the authenticated `GET /api/runtime` endpoint through `GatewayStreamingProvider.budget()`:
  - total, settled, reserved, provisional, available, utilization;
  - accepted / request limit, quarantined slots, admission frozen.
- Costs are **configured-price estimates** in integer nano-USD, not vendor invoices. Mock mode shows `Unavailable`/`—`; unknown real cost is never displayed as zero.
- Polling is 4 s, visible-tab only, non-overlapping, and failures are data only; inference never waits on a budget query.
- JSON/CSV export is user-triggered and bounded. No API keys, tokens, prompts, images, video, raw model output or evidence payloads are recorded.
- The Perception Lab is a separate runtime. Its telemetry and detector metrics are exported on `/perception.html`; the Runtime Lab does not fabricate one end-to-end session.

Read [runtime observability](docs/runtime-observability.md) for the existing-metrics audit, protocol, critical-event reserve, source/cardinality rules, metric-vs-trace OpenTelemetry boundary, admission states, deployment verification, and measured dashboard values.

## Bounded context buffer


Each sampling session owns a bounded, local history of frames that were actually captured. It is not a video cache.

- Default live bounds: **3 s**, **90 frames**, **3 MB**.
- Frames are stored as owned 96 × 54 RGBA copies. The buffer never retains a Canvas that a later frame can overwrite, and every lookup returns another copy.
- Eviction happens by age, frame count, and byte count, in that order. The UI and report show the eviction count and the reason breakdown.
- Video seek, restart, file switch, source switch, demo restart, and a new sampling session dispose the old buffer and create a new session ID.
- Page exit disposes the buffer. A back-forward-cache restore keeps the session because the page was not unloaded.
- Cross-session requests return `wrong-session`; they never leak frames from another session.

The buffer can answer:

```text
getLatestFrame(sessionId)
getFrameBySequence(sessionId, sequence)
getFrameAtTimestamp(sessionId, timestampMs, toleranceMs?)
getFramesBetween(sessionId, startMs, endMs, { maxFrames })
getRegion(sessionId, {sequence} | {timestampMs}, {x, y, width, height})
```

Results distinguish `available`, `partial`, `evicted`, `not-yet-captured`, `nonexistent`, `wrong-session`, `invalid-range`, `region-invalid`, `budget-denied`, and `disposed`. Every response carries the session ID, request start and completion, delivery time on success, latency, available range, captured range, and budget snapshot.

### Retrieval budget

Retrieval has its own rolling budget and shares a combined ledger with real-time sends:

- Retrieval: **6 frames and 2 MB / 5 s**.
- Combined real-time + retrieval: **26 frames and 4 MB / 5 s**.

Real-time adaptive sends and retrieval both pass a single ex-ante `ResourceAdmissionController`. It reserves capacity in the relevant sub-budget and combined total before delivery, commits on acceptance and releases on refusal. The fixed live comparison uses an independent ledger. The benchmark independently audits all three limits.

## Live retrieval demo

The page adds:

- Available history range, cache memory, frame count, evictions, and retrieval-budget usage.
- A bounded request/response log.
- Click a recent decision-timeline column to retrieve that buffered frame, including frames neither sampler sent.
- Click the retrieved frame to request a 24 × 16 local pixel crop.
- Explicit messages for evicted frames, budget denials, capture-gap requests, and session resets.

This is a mock agent. It does not call a model or MCP service.

## Task-aware decisions

Phase 3A adds a task-aware decision layer above the sampler:

- A typed `DecisionState` with task category, declared ROI, global/local/ROI change, repeated-change counters, remaining real-time/retrieval/total budget, cache range, and recent decisions.
- A finite action space: `SEND_FRAME`, `SEND_PREVIEW`, `DROP`, `WAIT`, `REQUEST_HISTORY`, `REQUEST_REGION`, `ESCALATE`.
- A pluggable `DecisionProvider` with mandatory score provenance. `RuleBasedDecisionProvider` returns heuristic weights; it does not pretend they are calibrated probabilities.
- Separate primary and fallback deadlines, validated proposals, cancellation across session or task changes, and a deterministic WAIT when both providers fail.
- A 100 ms decision interval so expensive model calls are never made on every frame. The shared sampler still owns budget, spacing, and silence refresh.
- No provider can mutate resource budgets or bypass admission.

The live page lets you choose a task, edit a custom ROI, inspect the decision log, and see remaining budget. The same provider is advisory by default; selecting **Task-aware (live gate)** lets an applicable `SEND_FRAME`/`SEND_PREVIEW` proposal permit a discretionary adaptive send. History and region proposals execute in the corrected replay. In the browser, users request history and crops through the timeline. The shared sampler still applies its budget, interval, and silence refresh.

See [docs/decision-model-integration.md](docs/decision-model-integration.md) for the Laya, AnyJev, Jev API, generic structured-output, and local-classifier adapter design, calibration requirements, latency budgets, degradation, and safety boundaries. Phase 3A ships no model, GPU work, paid API, or network provider.

## Deterministic benchmark

`npm run benchmark` runs the Phase 1B event benchmark and the corrected Phase 2 and Phase 3A replays, then the Phase 4A runtime simulation. The three visual suites reuse the same deterministic 30 fps, 96 × 54 replay fixtures where applicable.

Phase 2 compares:

- **A · Fixed 4 fps**
- **B · Adaptive local**
- **C · Adaptive local + cue retrieval**
- **Oracle · local + label-timed retrieval** (upper bound only)

C's only cue is a real system signal: the real-time sampler returned `budget`. It requests the latest buffered frame with a 500 ms minimum spacing. It does not read event labels. The 500 ms value is selected on the tuning suite.

The oracle requests a frame at the midpoint of each labeled event. It exists only to estimate the best case under label-perfect triggering. It also bypasses the production retrieval budget because it is not a deployable strategy. **It is not autonomous discovery.**

### Phase 2 held-out evaluation

9 observable events out of 10; one event is inside a capture gap.

| Strategy | Realtime recall | Post-retrieval recall | Retrieval frames | Total sent | Cache peak | Violations (rt / ret / total) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A · Fixed 4 fps | 88.9% (8/9) | 88.9% (8/9) | 0 | 139 | 1.87 MB / 90 | 0 / 0 / 0 |
| B · Adaptive local | 88.9% (8/9) | 88.9% (8/9) | 0 | 53 | 1.87 MB / 90 | 0 / 0 / 0 |
| C · Local + cue retrieval | 88.9% (8/9) | 100.0% (9/9) | 5 | 58 | 1.87 MB / 90 | 0 / 0 / 0 |
| Oracle · label-timed | 88.9% (8/9) | 100.0% (9/9) | 9 | 62 | 1.87 MB / 90 | 0 / 0 / 0 |

The key Phase 1B failure was `eval-motion-text`: irrelevant background motion exhausted the 20-frame budget, so the local policy missed the event. The cue strategy recovers it from 0% to 100% with 5 retrieval frames. The oracle recovers the same event with 1 retrieval frame. This demonstrates the value of a bounded buffer, not autonomous semantic understanding.

Results are written to:

- `benchmarks/results/phase1b-replay.{json,csv,md}` holds fresh local Phase 1B results, including wall-clock processing diagnostics.
- `benchmarks/results/phase2-corrected.{json,csv,md}` and `benchmarks/results/phase3a-corrected.{json,csv,md}` hold the versioned corrected replays.
- Historical Phase 1B (`latest.*`), Phase 2 (`phase2.*`) and Phase 3A (`phase3.*`) reports are preserved in `benchmarks/results/`. The page loads the historical Phase 1B summary and both corrected summaries from `public/benchmark/`.

The corrected replay uses captured evidence for spatial coverage, delivery before event end for deadline coverage, and delivery time for rolling spend. Simulated provider and retrieval durations come from the replay clock. See the [benchmark comparison](docs/architecture-audit-phase3r.md#corrected-results).

### Historical Phase 3A held-out evaluation

Phase 3A adds 9 held-out scenes: the original 6 plus deterministic task-ROI, repeated-event, and overlapping-event scenes. It compares A, B, C, and **D · Task-aware Rule Decision** under the same total frames/bytes budget, cache bounds, and time constraints. Task ROI is authored per scene; evaluator event regions are not used to create the ROI at decision time.

| Strategy | Realtime recall | Post-retrieval recall | ROI realtime recall | ROI post-retrieval | Retrieval frames | Total sent | Cache peak | Violations (rt / ret / total) | Decision latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A · Fixed 4 fps | 94.4% (17/18) | 94.4% (17/18) | 94.1% (16/17) | 94.1% (16/17) | 0 | 211 | 1.87 MB / 90 | 0 / 0 / 0 | — |
| B · Adaptive local | 88.9% (16/18) | 88.9% (16/18) | 88.2% (15/17) | 88.2% (15/17) | 0 | 113 | 1.87 MB / 90 | 0 / 0 / 0 | — |
| C · Local + retrieval | 88.9% (16/18) | 100.0% (18/18) | 88.2% (15/17) | 100.0% (17/17) | 16 | 129 | 1.87 MB / 90 | 0 / 0 / 0 | — |
| D · Task-aware Rule Decision | 72.2% (13/18) | 94.4% (17/18) | 76.5% (13/17) | 94.1% (16/17) | 22 | 99 | 1.87 MB / 90 | 0 / 0 / 0 | 0.037 ms |

D sends fewer total frames than B or C and improves its own real-time recall after retrieval, but it is not uniformly better: C reaches 100% overall and ROI recall on this held-out suite, while D misses some events. The benchmark reports the loss rather than hiding it. The decision score is a heuristic weight, not a calibrated model probability.

The historical recall uses the capture timestamp of each delivered or retrieved frame against the labeled event window. The corrected replay also checks the delivered crop footprint. Uncaptured events cannot be recovered. The buffer is short-lived; frames evicted before a request are returned as `evicted`. Task ROI recall is a separate metric over events whose annotated region intersects the authored task ROI.

## Verify and build

```sh
npm run typecheck
npm run test
npm run benchmark
npm run build
npm run preview
```

Tests cover:

- Buffer time/byte/frame limits, ownership copies, eviction reasons, lookup statuses, ranges, regions, disposal, and cross-session isolation.
- Retrieval budget, combined budget, denial, request logs, regions, wrong-session, and disposal.
- Unified ex-ante admission: sub-budget vs total, dynamic limits, rolling-window boundary, duplicate-accounting prevention, and sampler denial.
- Phase 2 cue replay, cache bounds, background-motion recovery, event-label isolation for cue decisions, deterministic digests, and report generation.
- Decision features, rule scoring, heuristic-vs-probability labeling, timeout/fallback, invalid-action rejection, low-frequency scheduling, task-aware replay, task ROI metrics, and Phase 3A report generation.
- Existing sampler, video lifecycle, Phase 1B fixtures/benchmark, timeline, rate, and formatting tests.
- Inference snapshot ownership, queue/dependency behavior, stale partial suppression, terminal evidence, reservations and deterministic replay across four scheduler/capacity combinations.
- Perception geometry/letterbox mapping, fixed/adaptive trigger, bounded latest-frame queue, and latency/FPS/drop metrics.
- Telemetry critical-terminal reserve, session identity, LRU series capacity, sensitive filtering, JSON/CSV and metric-vs-trace OTel mapping; cost-generation invalidation, frozen/cost/request/slot admission states, non-overlap polling and error degradation; runtime outcome/latency summaries.

GitHub Actions runs install, typecheck, all tests, the four replay suites, and the three-page static build (visual demo, runtime lab, perception experiment). For Cloudflare Pages, use the repository root, `npm run build`, and `dist`; set `NODE_VERSION=24`. The static build contains the three pages and the generated self-hosted Wasm; the model is fetched from its pinned Google Storage URL only after opt-in. No Cloudflare bindings are required. The static build also emits `public/_headers` for Cloudflare Pages: it relies on native `.js`/`.wasm` MIME types, scopes an immutable cache to the versioned runtime path, and applies two independent complete CSP rule blocks to `/perception` and `/perception.html`. If a custom CSP is used, mirror the policy in [the gateway deployment notes](docs/real-streaming-provider.md) instead of weakening the runtime page: it needs `wasm-unsafe-eval`, `worker-src`, and `connect-src https://storage.googleapis.com`.

### Browser checklist

The built pages were exercised in headless Chromium. The visual page covered timeline retrieval, region crop, eviction error, retrieval budget denial, task selection/ROI editing, live decision log and gate, and all benchmark panels. The perception page covered optional model load, detection, video seek/restart, live metrics, the two-phase benchmark, model unload, and a 390 px viewport with no horizontal overflow. The Runtime Lab was checked in Mock mode (cost unavailable), with a seeded gateway ledger (cost/utilization/quarantine), and at 390 px with no horizontal overflow. CI does not install a browser. Before a release, also check on real devices:

1. iPhone Safari: select a camera-roll MP4, play/pause/seek, click a recent timeline column, and crop a region.
2. Android Chrome: switch video files while playing, then retrieve a frame from the new session; confirm the old session is rejected as `wrong-session`.
3. Background/restore the tab and confirm capture and the bounded buffer resume without a burst.
4. Rotate a narrow phone and check the timeline, retrieval panel, task panel, decision log, observability/cost panels, and benchmark cards.
5. Perception page: enable the model on a real iPhone Safari and Android Chrome, grant/deny camera permission, run the 2 × 8 s comparison, and record load time, P50/P95, drops, thermal throttling, and battery use. These real-device checks are not available in this environment.

## Documentation

Read [ARCHITECTURE.md](ARCHITECTURE.md) for contracts, bounded buffer semantics, budgets, retrieval statuses, decision boundaries, benchmark isolation, and ownership; [docs/decision-model-integration.md](docs/decision-model-integration.md) for future model adapters; [docs/visual-perception.md](docs/visual-perception.md) for the Phase 4P.1 experiment; [docs/runtime-observability.md](docs/runtime-observability.md) for Phase 4O telemetry/cost; [ROADMAP.md](ROADMAP.md) for phase status; and [AGENTS.md](AGENTS.md) for coding-agent handoff.

## License

Apache License 2.0 is proposed for SemanticStream, pending repository owner confirmation. The repository currently has no project license file.
