# Subscription-only titles and prompt predictions

**2026-12-29 · Codex CLI 0.172.0 · Web UI 0.4.1 at `3459b74`**

**Subsequent owner decision** — Implement subscription-only experiments with explicit risk disclosure. Leave both off by default. The following feasibility findings describe the pre-implementation baseline.

**Original recommendation** — Keep both features disabled in production. A signed-in check demonstrated that experimental `thread/sample` can return both kinds of text without another visible turn. The interface offers no verified way to exclude all actions. The dedicated prediction request still returns `-32601` (not implemented). There is no dedicated title generator in the generated client methods.

Scope is the Codex subscription only. No new model provider, API billing, hidden agent turns or changes to the running service. The [existing safety conditions](../superpowers/specs/2026-12-28-codex-web-ui-0.3.0-design.md) still apply. The following observations inform a future design decision.

## One manual subscription check

A separate stdio App Server negotiated experimental methods and used a fresh temporary working directory. The CLI reported ChatGPT authentication, ordinary usage allowed and Luna, Terra and Sol available with low effort. The check used one new persistent root thread, read-only permissions, no approvals, short base instructions and disabled web search, hooks, apps, plugins, shell, image generation, memories and multi-agent features. No existing conversation was used. The disposable thread was archived after the check. Archiving retains history.

The source was one Luna turn about two possible button labels in a fictional library app. Each sample targeted that same completed turn, with MCP suppression, low effort requested and the model explicitly selected. Times are individual round trips. Token counts came from the sample responses.

| Request in order | Requested model | Input | Cached input | Uncached input | Output | Seconds |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Short JSON title | GPT-6 Luna | 6,057 | 5,992 | 65 | 12 | 1.53 |
| Follow-up question | GPT-6.1 Terra | 6,291 | 0 | 6,291 | 9 | 2.22 |
| Same follow-up request | GPT-6 Luna | 6,060 | 5,992 | 68 | 9 | 1.67 |

The title had one string field and both follow-ups ended in a question mark. All were short and contained a relevant term. No quality comparison is possible from one example. The App Server emitted one turn start and only user and assistant message items. The turns returned by `thread/read` were identical before and after the samples. The native prediction request failed even with experimental initialization and a signed-in account.

The usage snapshot moved by zero percentage points. Its resolution and timing cannot establish a per-request charge. A cache miss coincided with changing models. The same-model requests reused about 99% of input. These data do not establish which selection costs less on a typical Sol or Astra conversation. The response has no resolved model or effort field. The loopback check below verifies the model sent by the CLI. The live check establishes request acceptance only.

## Isolated CLI checks

Generate bindings separately using `codex app-server generate-ts --out "$standard"` and `codex app-server generate-ts --experimental --out "$experimental"` with fresh temporary directories. Compare `ClientRequest.ts`, `v2/ThreadSampleParams.ts`, `v2/ThreadSampleResponse.ts` and `v2/ThreadPredictionRequestParams.ts`. Sampling, cancellation and requesting predictions need [experimental initialization](https://learn.chatgpt.com/docs/app-server). A notification type in the standard bindings does not imply support for the request.

For reproduction, use a temporary home and working directory, no account, an HTTP Responses fixture restricted to loopback and no external network. Start a persistent root thread with a synthetic developer instruction. Complete one turn with a known user message and assistant response. Keep it loaded. Send `thread/sample` with its `threadId`, latest `expectedTurnId`, a distinct prompt, `disableMcp: true`, `effort: "low"` and an explicit model. Inspect the fixture request in memory. Use a fresh home for each configuration. Never include a live account in automated tests.

| Scenario | Observation |
| --- | --- |
| Sol parent, Luna and Terra samples, next normal turn | The provider saw the requested models and then Sol again. Two ordinary turns remained visible. An ephemeral source was rejected. |
| Source context and effort | The sample included markers from the developer instruction, user message and assistant reply. The fixture received medium or high effort according to the parent despite low being requested. The generated type makes effort overrides conditional on provider and model support. |
| Tool exposure | The fixture received automatic tool choice and declarations including execution, user input and collaboration. Disabling `prediction_preserve_parent_tools` did not remove them. A reduced configuration with shell, hooks, plugins, apps, multi-agent, web search and image generation disabled still exposed tools. |
| Synthetic tool results | Returning function calls for execution or user input, or a simulated completed web search, produced null sample text. No callback, visible tool item or continuation request was observed. A simulated provider event cannot prove what a hosted provider could execute before returning it. No positive guarantee of hook exclusion was established. |
| Cancel an open stream | Hold the response after `response.created`. Send `thread/sample/cancel` with the original RPC request ID. With `interruptOnCancel` both false and true, cancellation succeeded, the sample returned `-32603` and the loopback stream closed. Live cancellation and upstream metering remain unverified. |
| New turn while sampling | A normal send completed before the held sample was released. The late sample still returned text. A new request specifying the older source turn was rejected with `-32600` before reaching the fixture. |

## Conditions for reconsideration

1. Obtain a documented or otherwise verifiable guarantee that generation cannot invoke local or hosted tools, approvals, hooks or external actions. Confirm what inherited context is shared. A null result, prompt instruction or MCP suppression alone is insufficient.
2. Repeat cancellation and foreground preemption on an authorized disposable subscription thread. Verify experimental initialization against normal approval, reviewer and command payloads before changing the shared child. Keep [the production gate](../../src/server/codex/sampling.ts) closed until verified.
3. Compare inherited versus explicit Luna on representative synthetic Sol and Astra threads, with repeated warm and cold requests. Measure cache reuse, latency and available usage data. Avoid claims of quota savings without attributable measurements.
4. If cleared, start with titles. Preserve the existing first-three-exchanges policy, manual-name precedence and stale-result checks. Offer a per-feature model choice with inheritance as the baseline. Avoid silently substituting another model. A stale-source error must not disable sampling for the entire connection. The [original transport](../../src/server/codex/transport.ts) treated every `-32600` as loss of capability.
5. Treat custom predictions as a separate opt-in design decision. Begin on demand to bound usage. Discard results after new input, a new turn or a context change. Insert only on deliberate acceptance and never send automatically. Keep [native predictions](../../src/server/codex/predictions.ts) disabled pending actual method support.
