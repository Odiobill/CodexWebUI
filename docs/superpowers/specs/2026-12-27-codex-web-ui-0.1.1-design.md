# Codex Web UI 0.1.1 · Approval compatibility

27 December 2026 · Design decisions approved by the owner · Written specification for review

An owner starts work on desktop, closes every browser and opens the same conversation on a phone. If Codex needs a decision, the phone must show exactly what Codex offered. If the web UI cannot safely present the request, the owner must learn what happened even if the turn subsequently completed. Neither case should require repeating a command.

This independent patch preserves the [first-release design](2026-12-27-codex-web-ui-design.md). The owner calls the original release **0.1.0**. Its checked-in package and client identity currently say `1.0.0`. The patch will set the application package, root lockfile metadata and App Server client identity to **0.1.1**. Leave deployed files, existing history and tags untouched. Conversation naming, usage, Settings and Markdown tables belong to 0.2.0.

## Evidence and limits

The baseline is `db2d8c4`. The compatibility target is **Codex CLI 0.172.0**. Its default generated JSON Schema and TypeScript command parameters omit both `availableDecisions` and `additionalPermissions`. Generating with `--experimental` includes both. The [App Server approval reference](https://learn.chatgpt.com/docs/app-server#approvals) describes the decision list as optional. Schema generation and runtime capability negotiation are separate.

In an isolated read-only project with on-request user review, a local synthetic model requested elevated `pwd`. Without experimental opt-in the native server sent `item/commandExecution/requestApproval` with this ordered list.

```json
[
  "accept",
  { "acceptWithExecpolicyAmendment": { "execpolicy_amendment": ["pwd"] } },
  "cancel"
]
```

The transport decoded the request. The strict command scope in `src/shared/events.ts` rejected it. The compiled handler in `src/server/codex/requests.ts` emitted an unsupported event and returned JSON-RPC error `-32601`. Codex cleared the request, failed the command item and reported `Rejected("approval request failed")` to the model. The turn still completed. Omitting just the list let the current handler offer five decisions, adding session approval and decline. Separate native file and permission probes reached pending and resolved on denial.

This reproduces the reported failure mechanism. There is no production frame proving the original cause. Chromium and mobile WebKit both displayed the generic warning in a separate synthetic test, including after reload. The missing live warning remains unexplained. A mismatched turn currently takes a separate `-32602` path. No change to project trust, sandbox or reviewer settings is justified.

## Approaches

| Approach | Consequence |
| --- | --- |
| **Selected by the owner** · Require the explicit command list and retain each validated decision on the server | Preserves order, limits and exact native payloads. Older senders that omit the list receive a clear rejection. |
| Fall back to the response schema or policy proposals | Accommodates older shapes but can offer actions unavailable for this request. The reproduction demonstrates the risk. Rejected. |
| Enable experimental APIs globally | Expands the protocol surface for unrelated features and still requires per-request validation. The target already sends the list. Rejected. |

Ship separately so the approval path can be verified and released independently of the larger interface changes. This requires a separate release check and operator rollout.

## What the owner sees

Keep the existing inline request in the affected conversation, restrained teal controls, amber attention cues, light and dark themes and mobile drawer. Show the action, its reason and all material scope before the buttons. Render untrusted values as plain text with whitespace, argument boundaries and unusual characters distinguishable. Make long values readable within the card. Do not rely on a collapsed raw request dump.

For the example above the owner sees **Allow once**, **Allow and save a rule for commands starting with “pwd”**, then **Cancel and stop this turn**. No other action appears. No choice is preselected or triggered by opening the card, pressing Enter in the composer, a timeout or reconnecting.

| Native decision, only when offered | Interaction and effect |
| --- | --- |
| `accept` | Allow this action once, in one click. |
| `acceptForSession` | Allow for this session in one click. Explain which matching actions may proceed without another prompt. |
| `decline` | Decline in one click and let Codex continue the turn. |
| `cancel` | Cancel in one click and interrupt the turn. |
| `acceptWithExecpolicyAmendment` | Review the exact prefix argument array, explain that future matches may run without prompting, then explicitly allow and save. |
| `applyNetworkPolicyAmendment` | Review the exact host and persistent allow or deny rule, then explicitly save that action. Use distinct allow and deny wording. |

The first click on either persistent action expands a local confirmation in place. **Back** restores the choices without sending anything. Keep the scope visible. Focus Back initially, provide accessible names, support keyboard and touch, and let Escape back out of confirmation without sending native cancel. Confirming sends one answer. Opening confirmation on one device never reserves the request or confirms it on another. Changing requests, leaving the conversation, losing synchronization or receiving a resolution clears the confirmation. Disable stale controls immediately. Announce the outcome without implying that an approved command ran successfully.

## Native request boundary

Keep one persistent App Server child over stdio. Keep translation in `src/server/codex/`, with narrow application contracts in `src/shared/`. Preserve CLI configuration, native thread IDs and sequential CLI handoff. No new capability negotiation, session-file access, general RPC proxy, database migration or durable copy of prompts.

### Command validation

1. Accept frames only from the current child. Validate the RPC envelope and the registered project, active web-owned thread and matching turn. Preserve string and numeric request IDs as distinct values. Treat trace metadata as transport-only. Keep `startedAtMs`, `itemId`, optional `approvalId`, environment, reason and directory in their correct roles. Multiple callbacks can share an item. Never route an answer by item ID, callback ID or timestamp alone.
2. Require a nonempty `availableDecisions` array for **every** command approval. Missing, null, empty, malformed, unknown or contradictory choices invalidate the whole request. No partial menu, inferred fallback, synthetic decline or automatic grant. Validate nested fields strictly. Preserve order and distinguish multiple amendments of the same kind by their positions.
3. Use the actual decision objects as authority. Preserve the nested `execpolicy_amendment` argument vector and `network_policy_amendment` host and action exactly. Require a nonempty prefix with a usable executable or a nonblank host with action `allow` or `deny`. Where corresponding proposals are supplied, a listed amendment must match the execution proposal or a member of the network proposals exactly. Extra proposals create no buttons. Self-contained valid choices do not require duplicated proposal fields.
4. Validate the full request scope before publishing it. Reject an unknown security-relevant field, unsupported action kind or incomplete description that would prevent informed consent. Display only validated fields. Parsed command actions are supplemental and cannot replace the actual action.

| Request context | Required presentation and safeguards |
| --- | --- |
| Ordinary command | Show the exact command and supplied working directory, environment and reason. Missing `kind` has the native default `command`. An ordinary prompt without a usable command is unsupported. Only an ordinary command can carry an execution policy choice. |
| Managed network | A valid `networkApprovalContext` on kind `command` makes this a network prompt even if command text is present. Show host, protocol and rule effect. Do not infer a port or require a shell preview. Only this context permits a network policy choice, and its host must exactly match the context host. Never infer equivalence from aliases, wildcards or URL parsing. |
| `writeStdin` | Identify this as terminal input. The target approval parameters have no dedicated `stdin` or `processId`. Until a target fixture proves a reliable binding of exact input and destination to this callback, reject with a terminal-input compatibility warning. Never infer either from parent command text, a shared item ID or a nearby terminal event. A verified presentation must show both and cannot offer persistent rules. |
| `humanCommand` | Keep `requiredHumanApproval` disabled. Reject unexpected checkpoints. The target restricts these to fresh human accept, decline or cancel decisions. |
| `additionalPermissions` | Absent or null means no additional profile was supplied. Otherwise validate and show the full requested overlay, including network state, filesystem read/write lists, entries, deny rules, path or glob forms, special roots, subpaths and scan depth when present. Never flatten away restrictions or silently reinterpret paths. |

These are conservative compatibility rules for 0.1.1. Reject the entire request if any choice conflicts with its context, including a network rule without a matching host context, an execution amendment on a network prompt or a mixture of both policy types. An unknown special root whose meaning cannot be conveyed is unsupported. No permission overlay changes which decisions are available.

### Other request families

The explicit-list requirement applies only to command approvals. Preserve the existing contracts for other families and reject unrepresentable scope safely.

- **File changes** use the native file response enum. Show the matching turn and item’s latest file summary, including moves and any supplied grant root. Be explicit when details are unavailable. Explain the scope of session approval for the affected files without promising how Codex caches it. Keep accept, session accept, decline and cancel single-click. Never borrow a different item's paths or expose raw diffs.
- **Permissions** show the requested profile, working directory, environment and reason. Offer the requested rights for this turn or session, or deny with an empty turn grant. Grants are constructed from the validated request. Preserve restrictions and omit the optional response flag `strictAutoReview`. No browser-supplied profile or expanded rights.
- **Questions and MCP consent** retain existing typed validation, defaults and explicit actions, including cancellation of unsupported MCP forms. Do not translate legacy `execCommandApproval` or `applyPatchApproval` by guessing a current thread from `conversationId`.

## Exactly one answer across devices

Each pending entry owns its validated choices in process memory. Send authenticated clients a safe display model with one selector per choice and the existing request key. A command answer carries only that key, the selected position and an explicit confirmation indicator for a persistent rule. Reject unconfirmed policy changes, inapplicable confirmation flags, raw decisions, edited scope, forged amendments and invalid positions. Check the choice against this entry on the server and reply with `{ decision: originalChoice }`. The confirmation indicator records UI intent and conveys no extra authority.

Use the authenticated, origin-checked, CSRF-protected answer endpoint. Recheck project membership, current child generation, thread, turn, typed request ID and unique request token immediately before consuming the entry. After any asynchronous verification, repeat the live identity check and consume in one synchronous operation.

**Early approvals.** In all three isolated probes, the `turn/start` response and `turn/started` preceded the command, file or permission request. Treat this as observed ordering only. An approval arriving before the web service has actually sent the start has no eligible turn. While a start is outstanding, hold early approvals against that specific start and supplied turn ID. No answer is possible until a matching in-progress start response or matching native `turn/started` confirms the turn. Respect resolutions while waiting. Reject still-open unconfirmed requests with a fixed error and compatibility warning after a bounded wait, so a sender awaiting an answer cannot stall indefinitely. Mismatch, start failure or terminal state invalidates any remaining controls. Never transfer an entry to another start.

**Reused IDs.** A browser token protects against stale clicks. Native `serverRequest/resolved` carries only thread and typed request ID, so a token cannot disambiguate a delayed native resolution. Preserve the transport guard against duplicate outstanding RPC IDs. If a locally consumed or retired approval has yet to receive native resolution, reject ambiguous reuse of the same child, thread and typed ID without publishing another form. Quarantine that ambiguous identity for the rest of the child generation. A clean resolution before reuse allows a fresh token. Clear tracking on child exit and bound it in memory. If the bound is reached, fail closed for unverifiable identities and show a compatibility warning. Never restart the child to clear ambiguity.

| Event | Server and device behavior |
| --- | --- |
| Browser closes or loses connectivity | Leave Codex and pending requests running. Disable offline actions. Reconcile authenticated snapshots with buffered, sequenced events on reconnect or foregrounding. |
| Invalid answer | Reject without consuming the request. Leave a valid prompt available. |
| First valid answer | Consume atomically before the native write. Publish removal to every device. A competing or stale submission gets a conflict and refreshes. |
| `serverRequest/resolved`, matching turn completion, release or child exit | Expire matching controls, including open confirmations. Ignore stale generations and unrelated threads. Resolution can mean cleanup. Avoid claiming the owner approved anything. |
| Lost HTTP response or failed native write | Show delivery uncertainty and refresh. Never retry automatically. Only a fresh snapshot showing the same still-pending token permits a deliberate new submission, including a fresh confirmation where required. A consumed entry stays consumed. |

## Compatibility warnings

For a supported method with an unrepresentable command request, send a single fixed RPC error and create no pending form. Preserve the existing unsupported-request error path (`-32601`) and invalid-context rejection (`-32602`). Classify failures separately for the owner. Never turn a compatibility failure into a native approval choice. A warning must remain discoverable after a fast completion and when every browser was closed.

- **In the conversation**, show a compact **Approval unavailable** banner under the header. **See details** takes the reader to the matching inline explanation without forcing scroll on arrival. If the turn is outside loaded history, provide the explanation immediately and anchor it to the turn when loaded. Never display it under a different turn.
- **In navigation**, use a named amber indicator on the affected row, collapsed project and closed drawer or sidebar control. Derive attention from notices even when the thread is outside the loaded page. Preserve waiting, unread and failure states independently. A rejected request never counts as waiting.
- **In the explanation**, use fixed wording for missing choices, unsupported choices or unsupported scope. For example, “Codex didn’t specify which decisions are available. The web UI rejected the request. No permission was granted. Check CLI compatibility before trying again.” Use different wording for stale requests and uncertain delivery. Do not assert rejection if delivery is unknown.
- **When attribution is unsafe**, never guess a project, attach a notice to the selected chat or expose the incoming payload. Give a generic service-level compatibility warning for an unassignable approval. Ignore obsolete child frames. Preserve transport failure handling for undecodable envelopes.

Only **Dismiss warning** clears that notice's banner and navigation attention across devices. Opening a conversation, reading a result, closing a drawer, turn completion and native request resolution do not dismiss it. Dismissal leaves the inline explanation in server memory and never sends an answer to Codex. With multiple notices show a count and take the owner to the next undismissed explanation. An acknowledgement never covers a failure that arrived later.

Use an authenticated, same-origin, CSRF-protected dismissal bound to a unique notice ID. Verify ownership and project association where applicable. Concurrent dismissals are idempotent and cannot clear a later notice. Broadcast dismissal through the existing sequenced WebSocket stream and include state in snapshots. On uncertain dismissal, resync without automatic replay. Bind control state to notice identity across reconnects and child changes.

Keep only bounded, sanitized notice metadata in the web service. Retain the existing 64-notice budget, evicting dismissed explanations first. If all slots are outstanding, combine the oldest warnings into a generic, dismissible service-level count to make room for the newest detail. Change the summary ID whenever its membership changes so a stale dismissal cannot clear new failures. Service restart clears in-memory warnings. Project removal clears its scoped notices. Child replacement expires actions independently of warnings. Never persist diagnostics in offline caches, URLs or conversation history. Exclude commands, paths, labels, raw exceptions, trace data, private IDs, credentials and conversation content from diagnostic text and logs.

## Acceptance evidence required before release

Start with failing regression tests against the current implementation. Use generated 0.172.0 schemas with and without experimental fields, sanitized native-shaped fixtures, temporary projects and isolated state. Exercise the normal initialization path. Keep live accounts, operator data and production endpoints out of automated tests.

| Scenario | Evidence required |
| --- | --- |
| Elevated `pwd` example | The original test fails on the rejected frame. After repair both devices show exactly three ordered choices. Each independent synthetic selection yields the exact expected RPC result once. No unsolicited session or decline action appears. |
| Scope and decision matrix | Exercise all simple actions, distinct same-kind amendments, allow and deny, absent proposals, mismatched hosts, mixed policy types, additional permissions, unverified terminal input, trace, callback IDs and unsupported human checkpoints. Missing, null, empty, mixed-invalid and unknown lists produce one error, no prompt and a clear warning. |
| Confirmation and forgery | Back and Escape send nothing. A persistent change requires a second explicit action. Verify one-click session decisions, tampering rejection, stale tokens, races during confirmation and loss of sync. |
| Continuity | Close all clients, reopen on a phone, race answers and exercise early confirmation, mismatch, timeout, typed IDs, reuse before and after resolution, completion, child loss, delayed resolution and uncertain delivery. Verify at most one native reply per request and no automatic replay. |
| Diagnostics | Verify background and off-page attention, multiple failures, explicit dismissal on another device, retained inline details, bounded overflow, reconnect, service restart and redaction. Include unauthorized requests and cross-project attempts. |
| Existing functionality | Preserve file path summaries, permission boundaries, MCP consent, drafts, attachments, scrolling, read markers and ongoing work. Check keyboard, touch, long scope, dark and light layouts in Chromium and mobile WebKit. |

Run `npm run check`, `npm test`, `npm run build` and then `npm run test:e2e` with Node.js 24 LTS. Record versions, results and any unavailable checks. Follow the [operations guide](../../operations.md) for separate staging and release checks. No deployment, service restart or live configuration change is part of this design work.

The early-request guard, terminal-input evidence threshold, amendment matching, ambiguous-ID handling and overflow behavior are engineering recommendations for the owner's review. The builder chooses internal type names, validation helpers, route spelling, bounded wait and tracking limits, accessible component layout and test organization within these constraints. The written specification returns to the owner for review before implementation planning.
