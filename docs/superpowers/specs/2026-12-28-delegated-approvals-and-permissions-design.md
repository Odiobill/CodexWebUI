# Delegated approvals, agent activity and permission defaults

Companion to the [0.3.0 release design](2026-12-28-codex-web-ui-0.3.0-design.md) · 2026-12-28 · Awaiting owner approval

## Purpose and baseline

A developer should be able to delegate work, close every browser, reopen the parent conversation on a phone and answer the right worker exactly once. Preserve a compact composer and make the default reviewer consistent across devices. The owner reviewed the interactive prototype in compact and expanded modes and accepted the composer, activity strip, grouped cards and Permissions view. The prototype is illustrative. Native choices always take precedence.

Baseline 562ecca on main. Keep the [0.1.1 approval contract](2026-12-27-codex-web-ui-0.1.1-design.md), [0.2.0 design](2026-12-27-codex-web-ui-0.2.0-design.md) and [operating safeguards](../../operations.md). The current service tracks web turns by thread. A child request with no tracked target receives an error and an unassigned warning even after child notifications. A synthetic regression reproduces this path. It cannot prove the origin of any particular historical warning.

## Approaches and decisions

- **Delegation.** Better warnings alone would leave workers blocked. A full subagent workspace would add independent navigation and history management. Use the chosen integrated approach. Show verified descendants in the parent, including nested workers, without adding them to project lists, search or standalone chat routes.
- **Presentation.** A single queue hides concurrent work. Separate permanently open cards crowd phone screens. Group requests, let the owner expand and answer them independently and show compact identity and task context. Avoid raw protocol details and a separate agent history.
- **Control.** Read-only status would leave a stuck worker difficult to interrupt. A collective stop can affect unrelated work and partially fail. Offer confirmed individual interruption. Keep the parent's Stop scoped to its own turn. Make outstanding activity visible after parent completion or interruption. Permit a native follow-up when possible, with a contextual warning instead of blocking the composer.
- **Reviewer.** A new-conversations-only default leaves existing chats inconsistent. Apply one owner-wide web default to every conversation without an explicit override. A compact dropdown preserves the distinction between an explicit matching choice and inheritance without a separate reset button. Keep native inheritance for all agents.

## Evidence and compatibility

The [Codex subagent guide](https://learn.chatgpt.com/docs/agent-configuration/subagents) describes inherited permissions and interactive approval handling. The [App Server reference](https://learn.chatgpt.com/docs/app-server) describes approval callbacks. Neither establishes every ordering or field used below. Check generated standard and experimental JSON Schema and TypeScript against the exact target before implementation and release. Use standard initialization except for the separately gated sampling capability in the release design. Never opt into experimental APIs merely to obtain decision lists.

Observed with CLI 0.172.0 in temporary signed-out homes using a loopback synthetic model, standard App Server calls and process-local options. No live credentials, production endpoints, private session files or permission grants were involved.

- The default delegation mode exposed completed collabAgentToolCall spawnAgent items with sender, receiver IDs and a prompt. A worker spawned another worker. Metadata reads verified depth two, immediate parent IDs and a shared session. A separate collaboration mode exposed subAgentActivity items with agentThreadId, kind and agentPath. In that run workers lacked further spawn tools. Do not promise nesting in every mode.
- Child turn/started and status events arrived without a separate child thread/started in these runs. Metadata-only thread/read returned parentThreadId, sessionId, cwd, a nickname, nullable role and source.subAgent.thread_spawn with parent_thread_id and depth. Generated TS also showed the spelling subagent. Validate the observed wire shape and independently checked aliases explicitly. Never infer ownership from a name, path string, prompt, shared session or directory alone.
- Two sibling commands waited concurrently. Requests used child thread and turn IDs. The pwd example offered accept, a prefix amendment and cancel in that order. One exploratory synthetic rejection used decline outside that menu. This is no basis to offer it. Subsequent checks used offered Cancel or explicit interruption. File change via a shell-mediated patch, additional permissions and the no-action MCP form also reached the client with child IDs. Direct custom patch invocation was unavailable. Both tested modes rejected child request_user_input as root-only. Support a valid future callback within the existing contract without enabling or emulating the tool.
- Child interruption produced turn termination and request resolution. A parent finishing or being interrupted left an active worker awaiting approval. In the follow-up probe the parent finished, unsubscribed, resumed with the same ID and completed a distinct second turn. The original child was still waiting and its original Cancel resolved it. This does not establish survival after a child process restart, thread closure or loss of project access.

## Interaction contract

### Activity and approvals

Keep the existing teal palette, typography, theme support and licensed icons. The strip sits immediately above the composer. Hide it when no verified workers remain active or waiting. Collapse initially. Count distinct active agents including those waiting and count pending requests separately. Provide text equivalents for all status colors.

~~~text
Main task completed                              ⌃
3 agents still active · 2 requests awaiting input
  Atlas            Working                       Stop
  Nova via Atlas   Waiting                Review  Stop
  Orion            Waiting                Review  Stop
[ Message Codex…                                     ]
+  Model ▾   High ▾              ☑ Approve for me ▾  ↑
~~~

Expand to a bounded independently scrollable list. Display a verified nickname or neutral stable label, optional role and concise task context when reliable. Show a compact immediate-parent breadcrumb for nested workers. Never invent roles or use raw spawn instructions as a label. Prefer a short sanitized task name or verified request summary. Treat labels as untrusted text, distinguish duplicate names and omit uncertain context. A completed worker disappears from active counts. Retain the verified ancestry needed by its remaining descendants.

Use a distinct completed or stopped parent caption when supported by the actual outcome. Preserve failure and uncertainty states. Starting another parent turn updates the caption without assigning old requests to it. Keep the strip visible even when the owner can type a new message. Keep existing Steer and Stop semantics while the parent is working.

Show a shared amber request header in the transcript. Group concurrent requests for that conversation, including parent requests with a clear source, without duplicating existing controls. The earliest unanswered card starts open. Allow review in any order. Keep partially filled forms separate and preserve local edits when switching cards. Advance to the next unanswered card after a confirmed resolution. Never submit the next card or steal focus from another edited form. An uncertain delivery requires reconciliation. An individually collapsed card remains discoverable. Review expands and scrolls to the exact card, with keyboard focus. Preserve scroll during streaming updates.

Show source, verified task context, request-specific details, warnings and exact available decisions. Make the affected worker clear on cancel and persistent policy reviews. Offer no bulk answers. Preserve the existing request families, including file changes, additional permissions, supported MCP forms and user questions. Validate each by its own contract. Keep unsupported terminal input and unknown shapes blocked. Missing, null, empty, unsupported or contradictory command menus fail as a whole. Preserve native order, exact amendments and one-click one-time/session decisions. Persistent rules require a fresh explicit confirmation with the actual scope. No automatic replies granting access.

**Stop agent** opens a confirmation naming the worker. Explain that this interrupts the current task, changes remain, and other agents may continue. Cancel or Escape dismisses it. Confirm invokes turn/interrupt for that exact child turn only. Never implement Stop as an answer to a request. Disable duplicate stops in flight, show uncertainty on lost delivery, and reconcile before another deliberate attempt. Do not show success based on an acknowledgement alone. Invalidate stale confirmations on all devices. No recursive stop or promise that descendants cease automatically.

Carry attention to sidebar, phone drawer, off-page selections and Settings. Review from Settings returns to the verified parent and relevant request. Maintain the existing chooser for multiple requests and synchronized explicit warning dismissal. Keep explanations in bounded server memory. Waiting, warnings, unread results and failures remain independent. Hidden conversations stay unread. Preserve the mounted workspace, attachments, drafts, selection, focus and scroll.

### Compact composer and Settings

~~~text
Desktop   +  Model ▾  Effort ▾              ☑ Approve for me ▾  ↑

Phone     +  Camera                                             ↑
          Model ▾  Effort ▾                 ☑ Approve for me ▾

Settings → Permissions → Default approval behavior
  ◉ Use Codex default
  ○ Ask for approval
  ○ Approve for me
~~~

Place Permissions immediately after Appearance. Show plain descriptions and the current conversation's inherited or explicit choice when one is selected. Use full-page desktop sections and existing phone list/detail navigation. Preserve local-only Appearance. Remove permanent reviewer help and the reset button from the composer. Right-align the labelled checkbox with its separate chevron on the selectors' row. Truncate long model labels before reducing usable touch targets. Permit wrapping for accessibility and extreme widths. Keep accessible descriptions of the effective next-turn choice and show relevant save errors, unavailable states and restrictions.

- The checkbox reflects explicit choice first, then the global choice, then verified native behavior when known. A mixed checkbox means unknown native routing. First click from mixed selects automatic. Other clicks toggle explicitly, even when matching the global setting. Single click for a conversation.
- The chevron menu checks exactly one selection among Use Settings default, Ask for approval and Approve for me. Show the inherited value alongside the first option. Choosing it clears the override. Switching the global default never deletes explicit choices.
- Initially use Codex default. Confirm a change into global automatic review before saving. Explain the effect on new and existing inheriting conversations and that explicit choices and active work stay unchanged. Cancellation leaves everything intact. No additional confirmation for other global changes. Use Codex default omits the web override and may itself inherit automatic review. Explain this in Settings. A prior native override may persist in the session.
- The owner-wide preference applies across projects and devices. A draft's explicit choice stays in memory until first nonblank send. Inheriting drafts follow the current default. Changes affect subsequent normal turns only. Keep current routing distinct from next-turn intent. Never change active turns, steering, pending requests, sandbox, trust, native configuration, plugin settings or descendants independently. No Full access option.

## Service design and safety boundaries

The following technical choices are proposed for implementation. Keep one persistent App Server child over stdio, native ownership of execution and history, authenticated HTTP writes with origin and CSRF checks, and sequenced server-to-browser WebSocket changes. Keep upstream services private. No private content in URLs, logs, offline caches or new browser persistence.

### Separate ownership from presentation

1. Maintain a bounded in-memory registry per runtime generation. Anchor each tree in a server-verified registered parent conversation and a known web turn. Consume native delegation items, turn and thread lifecycle events alongside existing tracking. Require trusted evidence of the spawn relationship and validate metadata for each hop to the root, including the native source, matching IDs, session and registered directory identity. Reject missing, conflicting, cyclic, over-depth, cross-project or stale evidence. A valid nested worker may outlive its spawning turn. Preserve ancestry separately from active status. Never weaken normal project membership filters, expose child history or resume a child just to verify it.
2. Keep the parent display target distinct from native child thread, originating turn, typed request ID, generation and opaque request token. Keep the exact native reply payload server-side. Validate and claim the original request before asynchronous attribution. Correlate half-arrived starts and out-of-order notifications with bounded waiting. Fence pending admission against concurrent resolution, replacement and turn completion. No controls before verified attribution. If verification fails or times out, fail closed using the existing error and warning paths. Never guess a parent. Do not attach unverifiable detail to any conversation.
3. Validate current session, project identity, verified chain, generation, turn and pending token again before answering or stopping. Use authoritative server mappings, never a browser-provided ancestry or free-form thread ID. Reject ambiguous/reused IDs and stale controls. Preserve atomic single consumption across devices and independent sibling requests. Bind file details to the originating child item. For nullable MCP turn IDs require an unambiguous active child association or reject safely. Keep a request's original association through parent follow-ups.
4. Match resolution to the correct child and typed ID. Expire controls on child termination, invalid lineage, loss of project access, runtime replacement or session loss as applicable. A browser going offline disables actions and confirmations locally. It never stops work. Parent turn completion, interruption, a new parent turn and ordinary unsubscribe alone must not release child approvals. Keep the existing sequential CLI handoff rule and warn against handoff while workers remain active. Reconcile from fresh snapshots and buffered events on reconnect. A service restart cannot recreate a live callback. Never replay a decision, interruption or uncertain send.
5. Keep child execution and deltas separate from parent history. Extend shared snapshots and changes with minimal sanitized activity, source and attention data. Anchor pending groups at conversation level if the original turn is outside loaded history. Never make waiting on child metadata block normal chat, parent requests or snapshot completion. Bound pending work, concurrent lookups, depths, sizes, timeouts and retained tombstones. Reserve capacity for core calls even when optional reads stall. Release underlying reservations only on settlement or runtime replacement. On overload preserve already verified pending work, reject new unverified work safely and surface a compatibility warning.

### Lifecycle edge cases proposed after review

- A native thread/closed for the requesting worker expires that worker’s controls. For an ancestor, suspend affected descendant controls and dismiss confirmations while rechecking the chain, current project access, generation and originating worker turn. A closed ancestor alone does not establish descendant termination. Restore actionable controls only if the same live callback and full lineage are still verified, using fresh browser tokens. If proof fails within the bounded check, expire the controls and fail closed with a warning. A plain unsubscribe acknowledgement alone requires no such transition. Test both independent and paired notifications with fixtures and confirm actual closure semantics on staging.
- For the first release, require a verified spawn chain observed in this App Server generation and rooted in a web-owned turn. An existing worker may participate in later turns while that evidence remains valid. A new interaction alone with a worker created by the CLI or a previous runtime cannot establish ownership. Reject unmapped callbacks with an explicit compatibility warning. Do not reconstruct authorization from saved history or take over an external worker.

### Reviewer consistency

Store the global setting and a monotonic revision in a small additive SQLite migration from schema 7. Preserve per-registration/thread choices and their revisions. Existing null choices inherit, explicit user and auto_review remain explicit. On changed registration identity preserve current invalidation behavior. Do not persist worker state, prompts or native callbacks.

Broadcast a successful global update and include it in fresh snapshots. Protect global edits with revision checks. For normal sends validate the selected thread revision and, when inheriting, the global revision at dispatch. Include the relevant intent and revisions in operation identity for JSON and multipart requests. Check first sends and known empty-thread recovery too. Never silently send with a different default from the one last reviewed. Reject stale or incompatible clients when safety cannot be established. Retain draft text, attachments and overrides, refresh the current selection and require a new action. During uncertain preference saves re-read without replay. Explicit choices are independent of unrelated global edits.

Translate only to approvalsReviewer on normal turn/start. Manual sends user, automatic sends auto_review, native inheritance omits it. Respect unsupported reviewers and managed restrictions. Never fall back to another reviewer after rejection. Use observed native settings only for their verified scope. Never infer automatic review from a version, task label or checkbox alone. Preserve the original approval handler for every callback that still arrives.

## Verification and release

- Test first with synthetic fixtures and temporary state. Cover both delegation shapes, two siblings answered in reverse order, nested ancestry, missing nickname or prompt, duplicate names, interrupted ancestors, untracked children, stale generations, spoofed IDs, loops, malformed input, off-page parents, delayed metadata and bounded failure. Prove the existing untracked-child regression still fails closed.
- Exercise all five families, exact native menu ordering, persistent confirmation, Back, double answers, simultaneous devices, dismissal and retained explanations. Race resolution against verification, Stop against completion and stale Stop against a later turn. Close every browser, reopen on a phone, answer once and verify one native reply. Cover parent follow-up after unsubscribe/resume and pending work in Settings. Keep the original desktop and phone pwd regressions.
- Test migrations, matching pre-upgrade backup and rollback, conflicting edits, inherited and explicit choices, unknown native state, offline clients, authorization, first-send races, lost responses and no automatic replay. Verify exact reviewer fields and omission on steering. No CLI configuration changes.
- Run Node.js 24 LTS and npm with npm run check, npm test, npm run build and npm run test:e2e in order. Cover Chromium and mobile WebKit, narrow phones at 320 and 389 CSS pixels, desktop, both themes, keyboard and touch, long labels, stable focus and no overflow or offline private data. Report counts, skips and limitations.
- Separately authorize native staging checks with a disposable profile for the target CLI, policy behavior, command and permission scopes, CLI handoff, physical devices, service recovery and proxy behavior. Update README and operations guidance for rollout, old-client refresh, the new migration and restoring a matching backup. Keep deployment separate from development and use an independent SSH session after active work ends.

## Boundaries and next step

No agent creation UI, full worker transcripts, automatic approvals by the Web UI, recursive Stop, push notifications, inline diffs, passkeys, TOTP or native suggestions. Leave route names, module layout, exact resource limits, accessible components and test organization to the builder within these constraints. The release design governs local sounds, unavailable predictions and optional title sampling. This design does not authorize implementation. After owner approval, prepare a separate detailed plan for review and wait for explicit implementation approval.
