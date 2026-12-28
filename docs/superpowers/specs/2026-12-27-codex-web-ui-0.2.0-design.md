# Codex Web UI 0.2.0

27 December 2026 · Five-feature design approved, amended 28 December for per-conversation review · Baseline `cfb1d28` (0.1.1)

A developer starts work on desktop, closes every browser and continues the same conversation on a phone. In 0.2.0 they can also name that conversation, check subscription limits, inspect the installation, read wide tables, open interactive previews and select who reviews eligible actions. None of those activities should disturb a running turn or cause the owner to answer twice.

The owner selected the six features and trade-offs below. The screen arrangements, wire formats, bounds and error wording identified as proposals are engineering recommendations for this review. Examples use invented data. The [original design](2026-12-27-codex-web-ui-design.md), [workspace mockup and icon notices](2026-12-27-workspace-mockup.html) and [approval design](2026-12-27-codex-web-ui-0.1.1-design.md) remain the baseline. The owner delegated visual details after the existing client displayed a preview reference as text. No interactive 0.2.0 mockup has received visual sign-off.

## Continuity contract

- Retain one Fastify service and one persistent Codex App Server child over private stdio with standard initialization. Keep protocol translation in `src/server/codex/`, narrow typed contracts in `src/shared/` and React views in `src/web/`. Use the installed CLI's settings, trust, permissions, environment and native IDs. Codex owns history and execution. Never inspect session files. Keep CLI handoff sequential.
- Authenticate HTTP and the existing origin-checked WebSocket. Use same-origin POSTs with session and CSRF checks for writes and sensitive lookups. Keep search text, titles, references and content in bodies. Revalidate exact registered directory identity, eligible thread source and membership for scoped actions. Respect removal, replacement, archived and internal threads. Give fixed, redacted errors. No arbitrary RPC or file service.
- Preserve sequenced, generation-bound changes, snapshot buffering, gap recovery, foreground sync and offline controls. Clients request data over HTTP. The existing WebSocket remains server-to-client only. Private responses use no-store. Exclude private data from logs, diagnostic messages, URLs, service worker caches and browser persistence. Retain existing local preferences and selection. The original five features require no database changes. Section 6 proposes one additive migration for explicit reviewer preferences.
- Keep drafts and attachments in memory. An unsent draft creates no thread. Require nonblank text on first send. Preserve same-directory warnings without blocking unrelated work, model and effort settings, Steer, Stop, copy controls, scroll anchoring and per-turn read markers.
- Preserve the exact validated native command choices and order. Missing, null, empty, malformed, contradictory or unsupported choices reject the whole request with a clear compatibility warning. No inferred menu, grants, automatic Web UI answers or replay. Native reviewer routing in section 6 occurs before any callback to the Web UI. One-time and session actions remain single-click. Persistent changes require explicit review and confirmation of the exact scope. Keep all other approval families and identity checks intact.
- Only one valid answer consumes a pending request across devices. Expire stale controls and confirmations on resolution, loss of synchronization, replacement or turn termination as applicable. Preserve bounded server-memory explanations, explicit synchronized warning dismissal and independent waiting, warning, unread and failure states. Never infer execution success from approval. Reconcile uncertain actions before any deliberate new action.
- Optional data has its own loading, failure and retry state. Never await it to initialize chat, produce a core snapshot, send, answer or reconnect. Bound optional work and response sizes. Time out the UI without killing the shared child. Keep timed-out RPCs accounted for until settled or the generation ends so late replies cannot become unknown transport IDs. Suppress duplicate pending reads and discard obsolete results.
- Defer push, inline diffs, passkeys, TOTP, configuration and plugin management. Keep native prompt suggestions disabled pending independent verification. No service restart, production test, operator-state change or deployment belongs to this work.

## Evidence and limits

The installed CLI reported **0.172.0**. Its default and experimental JSON Schema and TypeScript outputs were inspected in isolated temporary directories. The methods below are present in both modes. Keep standard initialization. Generated types establish possible shapes, not a guarantee of availability or runtime values.

| Area | Evidence | Consequence |
| --- | --- | --- |
| Names | The [App Server reference](https://learn.chatgpt.com/docs/app-server) documents `thread/name/set` and `thread/name/updated`. The request has only threadId and name, the response is empty and the notification's threadName can be absent. Earlier disposable probes saw the result in native reads and filtered lists. | No atomic expected-name or revision check exists. Verify through reads and reconcile events. |
| Usage | The same reference describes `account/rateLimits/read` and `account/rateLimits/updated`. A read has a compatibility snapshot and an optional map. An event contains one snapshot. | No live usage was inspected. Validate sparse shapes and account transitions with fixtures. |
| Plugins | `plugin/installed` appears in generated bindings. An earlier isolated probe returned an empty inventory. The public reference does not document this method and advises against production use of `plugin/list`. The [CLI reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli) describes a separate JSON listing command. | No live inventory was queried. Treat installed inventory as optional and do not infer availability from CLI version. |
| Previews | Ordinary agent messages carry text. The realtime inlineVisualization presentation uses an index. Generic thread attachments carry JSON. Neither establishes an authorized HTML retrieval contract for ordinary chat. The current shell had CODEX_THREAD_ID and [upstream source](https://github.com/openai/codex/blob/main/codex-rs/core/src/exec_env.rs) describes injection when an ID is supplied. | Define a Web UI convention. Verify the environment on the target App Server workflow. Never guess a thread or dereference a path from prose. |
| Approval continuity | The owner reported live desktop and desktop-to-phone Allow once checks with `pwd`, including closing desktop and finding one completed command. | Preserve both as regression scenarios. Broader [manual release checks](../../operations.md#manual-release-checks) remain open. |

## Chosen approaches

| Decision | Owner's choice and reason | Alternative and cost |
| --- | --- | --- |
| Concurrent names | Compare on save and review conflicts. Editing can survive disconnects. | Last save wins loses edits silently. Edit leases need abandonment recovery. |
| Usage | Compact summary plus expandable detail and visible-client refresh. | A status alone hides capacity. One minimum conflates meters. Events alone can miss external use. |
| Settings | Dedicated responsive view with an explicit Review banner. | A desktop modal limits detail. A badge alone is easy to miss and automatic navigation interrupts the owner. |
| Installed plugins | Native installed inventory only. | A fixed-argument, timed, output-bounded and cached CLI fallback adds a process and uncertain version semantics. Show unavailable instead. |
| Tables | Adaptive cells with horizontal overflow and Markdown copy. | Unrestricted widths require excessive scrolling. Stacked cards lose column relationships. |
| Previews | Explicitly activated self-contained sandboxed frames with immutable-by-convention revisions. | Links lose inline interaction, automatic activation executes history, static previews lose behavior and a restricted JS runtime adds substantial complexity. The owner accepts incomplete network isolation for 0.2.0. |
| Generation | Optional reusable skill and project-local files per thread. | Prompt injection changes submissions, per-project instructions require maintenance, embedded HTML bloats history and managed storage adds lifecycle work. |
| Approval routing | One checkbox per conversation with native inheritance and no confirmation. | A global preference crosses thread boundaries. A confirmation adds friction. Full access and browser-generated approvals are excluded. |

## Workspace and navigation

Keep restrained teal actions, soft selected rows, amber attention, system typography, both palettes, legible focus rings, reduced motion and accessible names. Preserve Lucide and applicable Feather license notices in redistributed mockups and assets. Use touch targets around 44 CSS pixels, safe-area padding and readable contrast. Ellipsize long navigation text with an accessible way to read the full value. Keep the composer above the keyboard. Only the table or preview may scroll horizontally.

~~~text
Desktop                                         Phone
┌─────────────────────┬───────────────────────┐ ┌──────────────────────────┐
│ Codex Web UI        │ Gateway / Backup dry ✎│ │ ☰    Backup dry run    ✎ │
│ Search chats        ├───────────────────────┤ │          Gateway         │
│ Projects          + │                       │ ├──────────────────────────┤
│ ▾ Gateway         ✐ │ Transcript            │ │ Transcript               │
│   Backup dry run    │                       │ │                          │
│   Host mapping     ◌│                       │ │                          │
│                     │                       │ │                          │
│ Usage   5h 72%      │                       │ │                          │
│         7d 41%      │ Message Codex         │ │ Message Codex            │
│ ● Connected   ⚙  ⇥  │ +  Model  Effort    ↑ │ │ +  Model  Effort       ↑ │
└─────────────────────┴───────────────────────┘ └──────────────────────────┘
~~~

The phone drawer carries the same project controls, usage and footer. Keep sign-out and connection recovery available. The project list scrolls independently. On short screens bound the expanded widget height and scroll its details so navigation and connection status remain reachable.

## 1. Rename conversation

Replace only the workspace header's New chat action with a pencil named **Rename conversation**. Keep New chat on each project in the desktop sidebar and phone drawer. Hide rename for drafts and unsent recovery artifacts. Disable it until the selected saved thread is verified and synchronized. Allow renaming during work without starting, resuming, unsubscribing, stopping or changing the turn.

Prefill a compact labelled dialog with the full displayed title. Preserve the underlying nullable native name separately from the preview fallback. Trim the proposed name, reject blank values, show errors inline and retain input on failure. Enter saves outside composition, Escape cancels and closing returns focus to the pencil. A deliberate save disables competing submits while in flight. Canceling a dialog cannot undo a dispatched write.

~~~text
Rename conversation                 Rename conversation
                                    The title changed while you were editing.
Title                               Current title
[ Backup dry run             ]      Backup retention
                                    Your title
              Cancel    Save        [ Backup safety checks          ]
                                          Keep current    Save my title
~~~

1. Send target, original native name (including null) and proposed name. Serialize web renames per native thread across devices in the service. Keep the critical section short and independent of approvals. Recheck registration, child generation, native metadata and visibility using the history membership checks inside it. Compare native names, never the derived preview or updatedAt. Use an explicit unknown state if metadata is unavailable.
2. If the requested name is already current, return success without writing. Otherwise a mismatch yields a conflict with the current native and display names. Preserve the edit even if the change arrived while typing. **Keep current** closes without writing. **Save my title** compares again against the reviewed name. Enter in the text field must not implicitly overwrite a conflict. An explicitly focused button remains keyboard-operable. A further change requires fresh review.
3. Issue at most one native set per accepted attempt. Reconcile the empty response with current native metadata. Treat notifications as invalidations when incomplete or potentially out of order. Resolve only verified targets, including idle threads outside active-turn routing. Ignore obsolete child frames. Do not lose an idle rename merely because the server retains live summaries only for active partials.
4. Publish a sequenced title change and include authoritative selected title and native name in fresh snapshots independently of the first sidebar page. Update header, cached selection, loaded pages and other devices without resetting transcript state. Invalidate and rerun open native searches from the first page, preserving the query. Discard outstanding older results and cursors that could restore obsolete titles or membership. Refresh affected pagination without dropping selection or unread markers.
5. On uncertain delivery, show that status and re-read. Show the observed title, preserve any differing edit and require deliberate review before another write. A matching read establishes current state only. Do not retry automatically or let a known outstanding write race another local save. On lost membership expire the dialog safely. Independent CLI writers can race between comparison and set, and changes away and back are undetectable. Retain sequential handoff.

## 2. Subscription usage

Place **Usage** immediately above the connection indicator. Default expanded on desktop and collapsed on phone. Remember the local preference for each layout. Use a button with expanded state and a link to Subscription. Keep the compact summary on the main subscription windows. Indicate the worst known state across all meters with an accessible label, even when the affected meter is collapsed.

~~~text
Usage ▸        5h 72% · 7d 41%   ⚠

Usage ▾                         Plus
5 hours                     72% left
██████████████░░░░░░
Resets 18:30 · in 2h 14m
7 days                      41% left
████████░░░░░░░░░░░░
Resets Mon 09:00 · in 2d 16h
Additional meter · 1 hour   18% left · Warning
████░░░░░░░░░░░░░░░░
Resets 17:05 · in 49m
View subscription details →
~~~

**Interpretation.** Use a nonempty valid rateLimitsByLimitId map as the primary source. Fall back to rateLimits when no usable map exists. Never sum buckets or append a duplicate compatibility view. Prefer the matching compatibility limit ID for the main meter, then the codex key. If ambiguous, show named meters without asserting which is main. Keep separate limit IDs distinct even with identical labels. Do not expose private account identifiers.

Use the supplied limitName and actual windowDurationMins for primary and secondary. Prefer exact human units, with Primary or Secondary as neutral labels when duration is unknown. A slot alone does not mean five hours or a week. Compute remaining from finite usedPercent, clamped to 0–100. Apply thresholds to the unrounded remainder and avoid rounding across a displayed boundary. Above 25% is normal teal, above 10% through 25% is amber Warning, and 0–10% is red Critical. Pair colors with text and accessible remaining-value bars. Missing data never becomes zero. Format resetsAt as Unix seconds in device-local time with date when useful and a locally ticking countdown. Show plan and known credit balance or unlimited state without inferring access or converting tokens. No reset purchases, upsells, credential reads, scraping or usage estimates. Never disable chat based on usage.

**Refresh and reconciliation.** Share one bounded in-memory cache and one native usage read in flight per current runtime and identity across all clients. Use sanitized updates on the existing live stream and an independent authenticated read for initial state and recovery. A cache hit must not advance native freshness. Visible clients may request refresh, with the server deduplicating by freshness and reset boundary. No background timer is required on the server.

| Trigger | Behavior |
| --- | --- |
| First connection | Fetch immediately or reuse a fresh shared read. |
| Native event | Update only the identified meter immediately. Preserve omitted descriptive metadata and unrelated meters. Never merge an unidentifiable event into a guessed bucket. Reconcile ambiguity with a coalesced read. |
| Reconnect, foreground, open Subscription | Rehydrate cached state and refresh when older than 60 seconds. |
| Visible client | Refresh every five minutes. Stop periodic requests while hidden or closed. Native events may still arrive. |
| Reset reached | Show Checking for reset and request a fresh read once per expired boundary. Do not refill bars, infer recovery or repeatedly poll an unchanged past timestamp. |
| Manual refresh in Subscription | Request a fresh read, joining any pending read. Bound retries and respect backoff. |

Keep per-meter freshness and the last successful full-read time. An event for one meter cannot refresh the others. Ignore stale HTTP results after newer events or identity changes. Reconcile raced reads without losing newer fields. Authoritative complete reads retire absent meters. Treat malformed subsets as incomplete. Preserve metadata like known names across sparse events, but do not infer a recovered permission, spend-control or credit state from a null value. Invalidate on account changes, ambiguous identity transitions, runtime replacement and sign-out on the client. Clear old values before exposing a new identity and discard late replies. Keep identity comparison private to the server.

**States.** While loading show a quiet placeholder. Distinguish missing individual fields, partial usable results, unavailable integration or account, and temporary failure. Retain last known values on transient failure for the same identity, show refresh failure and last update, and mark values stale after ten minutes without successful refresh. Mute stale values and label them explicitly. After a failed reset check show that reset is unconfirmed. Use bounded backoff and expire cached data after a bounded grace period (proposed 30 minutes from last success). No raw native payloads reach the browser.

## 3. Settings

Replace the footer appearance selector with a **Settings** gear. Desktop opens a dedicated two-column view with Appearance selected by default. Phone opens a list followed by full-width detail views. The widget link opens Subscription directly. Keep section navigation local. Phone Back returns from detail to list and then workspace. Provide Back to chat, keyboard Escape and predictable browser Back without losing the underlying selection. Restore focus to the invoker or a surviving equivalent, including the phone drawer toggle.

~~~text
Desktop                                      Phone
← Back to chat    │ Settings                  ← Settings
                  │                           Codex needs input   Review
Appearance        │ Codex needs input  Review Appearance              ›
Subscription      │                           Subscription            ›
Installed plugins │ Theme                     Installed plugins       ›
About             │ [System] [Light] [Dark]   About                   ›
                  │ Applies to this device.
~~~

Keep the workspace mounted and inert behind Settings. Move focus into the view and keep hidden content out of keyboard and accessibility navigation. Continue the same subscription and snapshot reconciliation. Preserve selected thread, draft text, attachment objects, composer state, scroll anchor and focus. Disable read acknowledgement whenever covered, including by expanded previews. Require a synchronized foreground tab and actual visibility of the completed result after return. Clear any local persistent-policy confirmation on leaving the chat view. Keep the pending request itself until genuinely resolved. If selection becomes invalid, return to a safe chooser. Logout or revocation clears private state everywhere.

**Attention.** A compact amber banner persists across Settings sections without stealing focus. Review opens the matching conversation and reveals the live request. With several requests show a count and a conversation chooser. Remove resolved entries immediately, revalidate on selection and never synthesize an answer. Disable stale actions while offline. No inline approval buttons in Settings. Keep compatibility warnings discoverable separately with a route to details and the existing explicit dismissal flow. Completed hidden work stays unread.

| Section | Contents |
| --- | --- |
| Appearance | System, Light and Dark with instant feedback. Reuse device-local preference and follow OS changes in System. |
| Subscription | Same cache, labels, states and timestamps as Usage. Show all limits, plan, available credit details, last update and Refresh. |
| Installed plugins | Fetch on section entry through the existing child. Show installed names, local versions and enabled state as plain text. No actions to manage plugins. |
| About | Web UI version from package metadata, installed CLI version when reliably identifiable, and separate Web UI server and Codex connection states. |

For plugins request installed rows only with no installation suggestions. Proposed scope is the service profile with no arbitrary browser-provided working directories. Label the scope and do not promise discovery of every repository marketplace. Flatten marketplace results, filter installed=true and deduplicate by marketplace and plugin identity. Distinguish same-name entries. Use localVersion only, never the advertised version. Unknown version or enabled state is labelled unknown. Do not send paths, source URLs, icon URLs, credentials or raw load errors. Treat omitted marketplaceLoadErrors as empty where allowed by the JSON Schema. Any reported source error or invalid row makes results **incomplete**, even with zero usable entries. Only a successful complete empty response says **No installed plugins**. Unsupported method means **Unavailable**. A transient failure says **Couldn’t load installed plugins** with Retry. Bound and share active reads. Invalidate on runtime or identity change.

For About derive the application build and native client identity consistently from package metadata (0.2.0 at release). The native initialize response offers userAgent without a dedicated version. Extract only a verified CLI version or show Unavailable. Never expose the raw agent, home path, account or environment. Distinguish lost browser connection from a connected service whose Codex child is offline. Mark last-known status when disconnected.

## 4. Assistant Markdown tables

Extend the existing react-markdown agent-message renderer with [remark-gfm](https://github.com/remarkjs/remark-gfm). Use the same pipeline for restored and growing assistant text. Preserve literal user messages, tool activity and command output, image handling, fenced-code language labels and Copy code. Keep raw HTML suppressed. Allow only validated absolute HTTP(S) links with safe new-window attributes, including autolinks. Suppress remote Markdown images and reject malformed or unsafe destinations. Render strikethrough and noninteractive task checkboxes. No raw HTML plugin or arbitrary custom elements.

Use semantic headers, alignment, subtle borders, theme-aware header fill and inline Markdown. Wrap ordinary cells, bound long unbroken text and code, and let genuinely wide tables scroll inside their own accessible, keyboard- and touch-scrollable region. Show a subtle overflow cue while more columns remain. Keep Copy table outside the horizontal scroll area. Copy the original table Markdown from the current source positions, including escapes, delimiter and alignment, without adjacent prose. Announce success or failure. Never copy rendered HTML.

~~~text
                                  Copy table
┌───────────────────────────────────────────┐
│ Check           │ Result  │ Duration    → │
│ Desktop         │ Passed  │      12s      │
│ Mobile WebKit   │ Running │       …       │
└───────────────────────────────────────────┘
~~~

Before a valid header and delimiter arrive, show ordinary Markdown. Allow the parser to reinterpret the growing text. Render partial rows without crashing, inventing final values or duplicating text. Preserve the reader's vertical anchor and horizontal position as rows arrive. Test transitions with a visible approval above or below the table.

## 5. Interactive previews

**Trust model.** A preview is executable content. Opening it never grants a Codex request. A fingerprint detects a change relative to the referenced bytes. It authenticates neither the author nor the safety of the file. A project writer can create malicious content. Accept only the dedicated convention below, show a trust warning before execution and keep app controls visibly separate from generated UI.

~~~text
Workspace design                       Interactive preview
Only open previews you trust. Scripts can run here.
[ Open preview ]                               [ Expand ]

Workspace design                       [ Expand ] [ Close ]
┌─────────────────────────────────────────────────────────┐
│ Isolated preview                                        │
└─────────────────────────────────────────────────────────┘
~~~

A compact card replaces a recognized reference in assistant text. No prefetch, automatic execution or persistent activation. A deliberate Open preview or Expand activates that revision on this device only. Keep the same frame when expanding and restoring, with accessible close controls outside it and predictable focus return. Use available phone space and safe areas. Keep a visible way to return to pending work. Close destroys the frame and drops bytes. Proposed limit is one active preview per client. Tear it down on switching conversations, entering Settings, losing synchronization, removing the project, revocation or replacing the referenced item. Reopening, including after reconnect, requires fresh activation. No preview state synchronization, permission bridge or automatic resumption.

### Reference and companion skill

Proposed interoperable format for 0.2.0 is a standalone, top-level Markdown paragraph containing one versioned marker. The following literal example illustrates the syntax with a dummy fingerprint.

~~~text
[[codex-web-ui-preview:{"v":1,"file":"workspace-01.html","sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","title":"Workspace design"}]]
~~~

- Recognize only bounded, strictly validated complete markers in assistant messages, outside code, links, tables, quotes and raw HTML. Parse original text at Markdown block boundaries. Treat streaming fragments as inert until the item is final and verifiable. Never interpret user, tool or command text as preview instructions. Show a safe unavailable explanation for unsupported legacy visualization references, including path-based references from other hosts. Never resolve them. Keep ordinary code examples literal.
- Legacy example from the reported display failure, shown below with a fictitious path and Unicode escapes. `\uE200visualize\uE202{"path":"/example/preview.html","mode":"wide"}\uE201`. Match the actual U+E200, U+E202 and U+E201 delimiters, with the exact visualize tag and a bounded JSON object containing a path string, only as a complete standalone assistant paragraph. The mode and optional title confer no authority. Show **Preview unavailable in this client** without displaying the path or offering activation. Never open, stat, fetch or migrate the referenced file. Leave literal backslash escapes, bare paths, ordinary links, inline mentions and fenced examples alone. Test both a real delimiter sequence and these lookalikes.
- Proposed bounds are 1 KiB per marker, one plain title of 1–120 characters, exactly 64 lowercase hex digest characters and one ASCII basename with a short alphanumeric stem allowing internal hyphens and underscores, up to 128 characters including the lowercase .html suffix. Reject unknown versions, duplicate or extra fields, path syntax and control characters. Titles render as text.
- Supply an optional reusable `codex-web-ui-visualizations` skill and operator installation and removal instructions. Never auto-install it, change CLI configuration, inject prompts or edit project instructions. Rendering works without installation. Teach it to generate responsive, self-contained UTF-8 HTML with embedded CSS, JavaScript, SVG or Canvas, no remote dependencies or host-specific APIs, and a short text description outside the marker. Preserve applicable icon licenses. Do not include secrets.
- Use the exact registered thread working directory and verified current CODEX_THREAD_ID. The relative destination is `.local/visualizations/<thread-id>/<unique-name>.html`. Verify with isolated App Server fixtures and a disposable target CLI probe that the environment corresponds to the actual thread, including resumed work. Never use a subagent ID for the parent conversation. If the working directory or ID cannot be established, explain the limitation and fall back to text. Never inspect private Codex state.
- Create a fresh file exclusively for each revision. Never overwrite, silently delete or follow links while creating previews. Hash the exact final bytes with SHA-256. Include the basename and digest in the marker. Limit each file to **5 MiB (5,242,880 bytes)**. The owner manages retention and disk usage. Explain how to exclude these private files from Git and published assets without silently changing ignore rules. Removing a registration revokes access and leaves files intact.

### Retrieval and isolation

1. On activation send a protected POST with the project, thread, turn and assistant item identities plus the marker occurrence. The service verifies current project and thread membership and resolves the exact marker from authoritative finalized native content or a verified current server copy. Never authorize a browser-supplied path, digest or marker alone. Bound history lookup and fail safely if the item is unavailable. Revalidate after asynchronous work and discard late responses after closing or changing targets.
2. Derive the path from the registered directory, validated single-component native ID and validated basename. Reject traversal, absolute paths, alternate separators, encodings, symlinks in any component, nonregular files, multiple hard links and escape by directory replacement. Use race-resistant directory-relative opens or equivalent Linux controls. A string prefix or a realpath check followed by reopening the pathname is insufficient. Verify the opened object, read at most limit plus one byte, hash and return only the same verified bytes. No directory listing, arbitrary path probing or static project mount. Missing, changed, oversize, invalid and unavailable states never execute. Avoid disclosing whether a foreign file exists.
3. Return inert data to the authenticated parent, never a directly navigable same-origin executable artifact. No-store, no sniffing, no referrer, no secret query tokens, no preview bytes in live events or offline storage. Keep the application CSP and frame-ancestor protection intact. A plain srcdoc can inherit restrictions that prevent inline scripts. Verify the delivery design in both engines rather than enabling unsafe inline scripts on the application.
4. Proposed delivery uses a dedicated fixed, content-free preview bootstrap document with its own restrictive response policy, frameable only by the application. Embed it with sandbox allowing scripts alone, **without allow-same-origin**. Bind a one-use transfer to that exact fresh frame, for example through a bootstrap-created MessageChannel, checking source and expected lifecycle. Send only verified HTML through the private port and close it before execution. No general message listener accepting commands, navigation, resizing, credentials or application actions from generated content. Keep restrictions on the executing document even if the bootstrap is replaced. Never insert preview markup into the parent DOM.
5. Constrain the preview response with CSP sandbox, default deny, only necessary inline scripts and styles and embedded data images, no external scripts, connections, base changes, forms, workers, plugins or nested frames. Deny sensitive device capabilities. No top navigation, same-origin privileges, downloads or popups. Ignore preview requests for application operations. Keep CSRF, origin and session checks on the service regardless of sandboxing. Fail closed if isolation or digest verification cannot be established.
6. **Accepted limitation.** Ordinary external resource loads and network APIs are blocked. [HTML sandbox navigation rules](https://html.spec.whatwg.org/multipage/browsing-the-web.html#allowed-to-navigate) permit a frame to navigate itself. Do not promise total network isolation, zero resource exhaustion or safe execution of hostile scripts. Document this before use and in operations guidance. No arbitrary remote dependencies, custom JavaScript interpreter or full host visualization runtime in this release.

## 6. Per-conversation permission selector

Place **Approve for me** beside the model and effort controls, wrapping onto a compact line under the composer on phones. One click changes the selection without a dialog. Keep the approved setting visible and accessible across devices. Explain that Codex reviews eligible actions automatically and can still ask for input. This is the only permission-related override. Never offer Full access or edit CLI or project configuration.

~~~text
+   Model ▾   Effort ▾                       ↑
☑ Approve for me    Applies to the next turn
~~~

**Native contract.** [Permissions](https://learn.chatgpt.com/docs/permission-modes) and [Auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review) describe a separate reviewer that can allow or refuse eligible requests. Standard and experimental 0.172.0 schemas and bindings accept approvalsReviewer on thread/start, thread/resume and turn/start. The override can carry into subsequent turns. turn/steer lacks this field. Standard start and resume responses report the reviewer. Standard thread/settings/updated carries threadSettings.approvalsReviewer. Ordinary thread/read does not report it. The settings update request is experimental and unnecessary. Verify runtime behavior with disposable fixtures before release.

- **Inherit** by omitting the override until explicitly changed. Show the effective reviewer from verified current native settings when available. A project-scoped config/read top-level approvals_reviewer can inform a draft default, never prove an existing thread's actual state. Do not resume a thread merely to inspect it. Show **Using Codex default** with an indeterminate checkbox for unknown state. First activation selects automatic review explicitly. Identify unsupported values separately, including guardian_subagent unless its equivalence is verified.
- **Checked** requests auto_review. **Unchecked by the owner** requests user, even when the CLI default is automatic. Pass only approvalsReviewer on the next normal turn/start and later normal web turns for that thread. Never substitute approvalPolicy, sandbox, permission profiles, trust or tool overrides. Maintain the native policy even when it means some actions never prompt. This is a reviewer selection, not a guarantee of matching every desktop permission preset.
- On a draft, keep the optional choice local until the first nonblank send. Apply it to that first turn. Bind the preference to the verified ID once created, including known empty-thread recovery. Never copy it to a different draft or thread. Opening a chat or toggling must not start work.
- For saved threads, persist and broadcast the selection immediately after authenticated, CSRF-protected server validation. Keep selected next-turn intent distinct from observed current routing. Label a difference while work runs. A click during a turn leaves that turn, Steer, Stop, pending requests and confirmations unchanged. Native review may still cause manual requests. Preserve 0.1.1 behavior for every callback received.
- **Proposed persistence.** Store explicit choices and a monotonic revision in a small SQLite table keyed by registration and native thread with project cascade. Absence means inherit, revision zero. An explicit recovery reset retains the advanced revision with a null choice to prevent stale edits. No model selection required. This survives restarts and prevents an unnoticed return to automatic review after the owner selected manual review. Preserve across sequential CLI handoff, disclose the saved web choice before the next web send, and invalidate on removal or changed directory identity. The app writes no CLI files. A native turn override may remain effective in that session. Never promise isolation from later native session defaults.
- Serialize change and normal send decisions by thread. Compare the observed revision for edits and normal sends to prevent a stale device from silently sending under a different saved selection. On conflict, refresh the displayed choice, preserve the draft and require a new action. During a save disable competing normal submission. Do not block Stop, Steer or answers. On lost acknowledgement re-read without replay. Reconcile sequenced changes and snapshots, including off-page selections. Keep the model preference independent.
- Disable changes while offline or when known unsupported or managed restrictions preclude the change. Explain why. Do not infer support from a version string or enable experimental APIs. On explicit native rejection preserve the draft, report failure without claiming the setting took effect and never retry with another reviewer. Allow a deliberate supported choice or an explicit return to inheritance in recovery. If an outcome is uncertain use existing operation recovery. Never mark a request granted or synthesize an answer from this control.
- On upgrade, refresh old clients before sending. A saved preference requires a matching revision on normal sends. A legacy send without a revision may proceed only with no saved preference. Back up the database before migration. An older binary rejects newer database versions, so rollback requires the matching pre-upgrade backup as described in operations.

## Acceptance and release evidence

Use Node.js 24 LTS and npm. Begin implementation with failing focused regression tests. Use synthetic native frames, isolated temporary projects, fake time, disposable state and local HTTPS. No live accounts, private profiles, production endpoints, real elevated commands or external network destinations in automated tests. Keep CLI compatibility probes separate and disposable. Exercise Chromium and mobile WebKit, both themes, keyboard, touch and narrow screens.

| Scenario | Required evidence |
| --- | --- |
| 0.1.1 continuity | Preserve all existing tests. Close every browser during work and during the ordered three-choice pwd request. Recover on phone, answer once and observe one native reply and one completed command. Race devices, lose replies, expire stale controls, confirm persistent rules afresh and synchronize warning dismissal while retaining explanations. Exercise invalid lists and off-page attention. |
| Rename | Header and project controls, draft exclusion, blank, composition, Enter and Escape, running and idle threads, unnamed fallback, off-page selection, native search entering and leaving results, stale pages, missed or reordered events, disconnect before and after delivery, identical names, two competing saves and repeated conflicts. No new turn or thread. Reject cross-project and obsolete-runtime operations. |
| Usage | Map and fallback without duplicates, two windows and separate meters, threshold boundaries, missing duration and reset, sparse updates, unknown IDs, stale and partial data, null permission state, changed identity, local date boundaries, unchanged expired timestamps, simultaneous foregrounds and refresh clicks, hidden clients, failed or hung RPCs and late responses. Verify one in-flight read and continued chat. |
| Settings | Preserve local themes, unsent drafts, attachments, selection, scroll and focus across desktop and phone navigation. Complete a turn while covered and verify it stays unread. Exercise multiple pending requests, remote resolution, dismissal and loss of sync. Test installed rows, disabled and unknown states, differing catalog versions, empty, incomplete, unsupported and failed inventories, About fallbacks and independent connection states. |
| Markdown | Historical and chunked wide tables, split delimiter and partial final row, escaped pipes, alignment, code, emphasis, links, task lists, copying original source, clipboard failure, horizontal and vertical position. Test hostile tags, URLs, image requests, literal user text and unchanged code and command controls. |
| Preview lifecycle | Generate two independent revisions in a disposable thread and reopen both on a second device. No execution before activation or on reload. Exercise close and expand, missing files, changed bytes, exact size boundary and overflow, malformed and legacy references, code examples and partial output. Verify the optional skill's fallback without usable identity. |
| Preview security | Reject forged references and IDs, revoked sessions, wrong origins, traversal, links, filesystem races and stale delivery. Check parent DOM, cookie and storage isolation, forms, messages, external fetches and images, nested frames, popup and top navigation restrictions using synthetic local receivers. Verify application CSP remains effective, no private caching and no preview action reaches Codex. Record self-navigation limits separately. |
| Reviewer | Test inherited manual, automatic and unknown states, draft isolation, explicit user against an automatic default, saved choices without models, competing device edits and sends, active turns, reconnect, restart, CLI handoff, rejection, unsupported policy and uncertain delivery. Assert exact native fields on normal turns only, no configuration changes and no automatic callback answers. Test upgrade, project cleanup and rollback with temporary databases. |
| Resilience | Optional failures never prevent snapshots, answering or sending. Check stale generations, bounded queues and caches, log and URL redaction, offline reload, sign-out and project removal. Preserve CLI handoff and all remaining manual release gates. |

Run in order after implementation and record versions, results, skips and limitations.

~~~sh
npm run check
npm test
npm run build
npm run test:e2e
~~~

Update README and operations guidance for release identity, compatibility, preview trust and retention, optional skill setup, data states, manual checks and recovery. Keep deployment separate, after active turns finish, using an independently authorized SSH session. No automatic rollout.

## Review boundary

The builder chooses module boundaries, endpoint spelling, validation helpers, dependency versions, accessible components, cache bounds where unspecified, timeout and backoff values, and test organization within these constraints. The marker syntax, bootstrap mechanism, cache grace period and interaction details above are proposed defaults. Changes to isolation guarantees, supported execution, scope or owner decisions return for review. Approval of this specification permits a separate detailed plan. Implementation requires explicit later approval.
