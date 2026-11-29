# GLM-4.7-Flash real inference acceptance (Phase 4I-R)

This phase reuses the existing Node gateway, browser adapter, scheduler and persistent ledger. It does not add a second gateway, scheduler or cost store, and it does not enable Cloudflare Workers or public access.

## Provider contract

External facts checked against the Zhipu/BigModel documentation on 2026-11-29:

- Endpoint: `https://open.bigmodel.cn/api/paas/v4/chat/completions`
- Model id: `glm-4.7-flash` (present in the official Chat Completions model enum)
- Authentication: `Authorization: Bearer <API key>`
- Streaming: `stream: true`; final `data: [DONE]`
- Text delta: `choices[0].delta.content`
- Thinking: GLM-4.7 supports `thinking: {"type":"disabled"}`; we do not display `delta.reasoning_content`
- Usage: `usage.prompt_tokens`, `completion_tokens`, `total_tokens`; GLM streaming usage is **cumulative**, not additive. With `stream_options.chunk_include_usage: true` it may appear on every chunk; the terminal uses the latest value. If absent, usage is unknown and the hold stays provisional.
- Finish: `stop` is a completed answer; `length`, `sensitive`, `network_error`, `tool_calls` and context-window termination are not a successful complete answer. A terminal still requires the `[DONE]` marker.
- HTTP errors: non-2xx responses are explicit gateway rejections only for the listed client/rate-limit statuses; a malformed stream or EOF without `[DONE]` remains unconfirmed and quarantined.
- Cancellation: the provider has no per-completion cancellation acknowledgement. Existing cancellation grace, late-output blocking and fenced slot behavior are unchanged.

### Current price status

Official BigModel material states GLM-4.7-Flash is a free model (launched 2026-01-19; free page and announcement). The current public pricing table does not show a paid per-token price for this model. **Account eligibility and actual billing must still be confirmed in the user's BigModel console before the first paid-capable request.**

The gateway ledger requires positive price ceilings. For the first run use conservative `1 nanoUSD/token` input and output ceilings, while reporting that the provider's announced list price is zero. This keeps hard request/token/budget limits without claiming a vendor invoice. Do not change to a more expensive model or create a second ledger.

## Local configuration (user performs; never paste the key into chat)

Generate a distinct local bearer token:

```sh
python3 -c 'import secrets; print(secrets.token_hex(32))'
```

Set the provider key only in the local shell/secret store. Do not put it in source, `.env` committed files, GitHub, a PR comment or a developer prompt.

```sh
export SS_ENABLE_REAL=YES
export SS_PROVIDER_PROFILE=glm
export SS_PROVIDER_MODEL=glm-4.7-flash
export SS_PROVIDER_URL='https://open.bigmodel.cn/api/paas/v4/chat/completions'
export SS_PROVIDER_KEY='<user-local-BigModel-key>'
export SS_GATEWAY_TOKEN='<distinct-random-32-plus-character-token>'
export SS_STATE_FILE="$PWD/.glm-acceptance.local"
export SS_MAX_CONCURRENCY=1
export SS_MAX_REQUEST_BYTES=24000
export SS_INPUT_TOKEN_RESERVE=2048
export SS_MAX_OUTPUT_TOKENS=128
export SS_MAX_REQUESTS=8
export SS_BUDGET_NANO_USD=100000000
export SS_INPUT_NANO_USD_PER_TOKEN=1
export SS_OUTPUT_NANO_USD_PER_TOKEN=1
export SS_UPSTREAM_TIMEOUT_MS=60000
export SS_CANCEL_GRACE_MS=1500
export SS_PORT=4180
```

`SS_STATE_FILE` must end in `.local` and its parent must exist. Do not delete it to reset the request/cost caps. Do not reuse a company key.

## Real acceptance runbook (maximum 8 upstream calls total)

Only start after the user explicitly confirms the local key and budget. Every smoke/UI/retry attempt counts.

| Step | Planned calls | Verification |
| --- | ---: | --- |
| A. Connectivity / streaming smoke | 1 | `SS_RUN_REAL_SMOKE=YES npm run gateway:smoke`; real completion ID, TTFT, usage, ledger settlement |
| B. Agent text | 1 | `http://127.0.0.1:4180/agent.html`, Gateway mode, Chinese question, real stream |
| C. Structured event | 1 | System Monitor/event input; inspect structured text, no image |
| D. Visual perception → GLM | 1–2 | local video/camera, opt-in EfficientDet + tracker + semantic event + policy + gateway |
| E. Interruption / stale event | 1 | abort generation, verify late output blocked and terminal/settlement |
| Failure reserve | 0–2 | do not exceed 8 total |

Do **not** run `gateway:smoke --compare` in this phase: it makes up to 12 requests and is refused unless the ledger has enough request/request-cost budget.

### A. Smoke

```sh
SS_RUN_REAL_SMOKE=YES npm run gateway:smoke
```

One short prompt is sent. Record:

- real `providerRequestId` (upstream completion id), model id and HTTP/business status;
- client dispatch latency and first streamed text;
- input/output tokens and ledger settled/provisional/reserved values;
- whether `[DONE]` and `finish_reason: stop` arrived.

Do not treat a successful request as answer-quality acceptance.

### B–E. Browser

1. Start `npm run gateway`.
2. Open `http://127.0.0.1:4180/agent.html` (loopback only).
3. Use Gateway mode and the local bearer token; never enter the provider key in the page.
4. Keep one provider request active at a time.
5. For visual acceptance, enable the detector, use a real camera or repeatable local video, and verify the model receives only bounded structured text.
6. For interruption, stop the generation; verify no late text is displayed and the ledger terminal is trustworthy.
7. If any request fails, do not automatically retry. Record the exact HTTP/stream stage and stop if price/model/permission is uncertain.

## Credential and deployment guardrails

- Gateway binds `127.0.0.1` only; no Cloudflare Tunnel/public exposure.
- `SS_GATEWAY_TOKEN` and `SS_PROVIDER_KEY` are distinct.
- No provider key in browser JS, build output, logs, telemetry, PRs or issue comments.
- One gateway and one ledger per controlled budget.
- No paid Cloudflare resources; no automatic model switching; no autonomous repeated calls.
- A canceled request may still be billed by the provider; absent usage stays provisional/fenced as before.

## Reporting

The acceptance report must state actual call count, input/output usage, model id, request IDs, settled/provisional amounts, whether the vendor invoice was verified, and which tests were real vs fixture/mock. It must keep the PR draft until a real model initialization/response is actually observed.
