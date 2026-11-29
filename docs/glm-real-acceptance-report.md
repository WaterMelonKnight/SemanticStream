# GLM-4.7-Flash acceptance report

Status: **WAITING_FOR_LOCAL_KEY / NOT_RUN**

No real GLM request has been made in this checkout. The provider key was absent from the local process environment, and this phase forbids guessing account eligibility, price, or using a shared/company key.

| Field | Value |
| --- | --- |
| Provider | Zhipu BigModel |
| Endpoint | `https://open.bigmodel.cn/api/paas/v4/chat/completions` |
| Model | `glm-4.7-flash` |
| Public model status | Official free-model page/announcement says free; current account eligibility and billing are **not verified** |
| Gateway profile | `glm` |
| Real requests used | **0 / 8** |
| Endpoint reachability probe | `POST https://open.bigmodel.cn/api/paas/v4/chat/completions` with no Authorization returned HTTP 401 / code 1001; network reachable, no model call |
| Prompt input reserve | 2048 tokens/request |
| Output limit | 128 tokens/request |
| Gateway concurrency | 1 |
| Ledger budget | 0.1 USD (100,000,000 nanoUSD) |
| Configured price ceilings for the first run | 1 nanoUSD/input token, 1 nanoUSD/output token (conservative; provider-announced list price is zero) |
| Real input/output tokens | none |
| Actual vendor cost | none incurred / not applicable |
| Smoke | **NOT_RUN** |
| Agent text real stream | **NOT_TESTED** |
| Structured event → GLM | **NOT_TESTED** |
| Video/camera → detector → GLM | **NOT_TESTED** |
| Interruption/settlement | Offline fixture only; **real NOT_TESTED** |
| Quality | **NOT_ASSERTED** |

## Offline evidence

- GLM profile request-body and SSE decoder tests pass, including `reasoning_content` separation, cumulative usage (not summed), `finish_reason` terminal handling, missing `[DONE]` rejection, and request shape.
- Existing gateway scheduler, cancellation, fenced-slot, ledger, quarantine and browser-adapter tests pass.
- `npm run gateway:fixture` remains a local simulation and is not evidence of GLM latency or live usage.

## To start the real run

The user must configure `SS_PROVIDER_KEY` and `SS_GATEWAY_TOKEN` in their local process environment, confirm the BigModel account can call `glm-4.7-flash`, and explicitly authorize the maximum eight-call run. Follow [glm-real-acceptance.md](glm-real-acceptance.md). Never paste the provider key into chat, source, GitHub, or a PR.
