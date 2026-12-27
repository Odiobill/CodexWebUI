# Codex Web UI · First release

Approved design · 27 December 2026

One developer uses an always-on Linux VPS from a desktop browser or installed phone PWA. SSH remains the place to set up Codex, credentials, plugins, skills and development tools. The PWA handles day-to-day project conversations. Owners can use an ordinary HTTPS reverse proxy without a specific hosting stack or plugin.

**The main test** is to start work on the desktop, close every browser, then open the same thread on a phone. The owner should see what happened, answer a pending question once and continue without restarting the task. The local PC can be off.

The owner approved the [interactive desktop and mobile layouts](2026-12-27-workspace-mockup.html), the scope below and the single-service approach. Open the saved HTML in a browser. Its projects, models, activity and predictions are examples. Device switches, reset and the simulated phone frame belong to the preview. The operating details and defaults below apply to the first release.

## What the owner sees

### Projects and navigation

- After a password sign-in, reopen the requested conversation when it still belongs to a registered project. Otherwise show the last conversation on this device or a project chooser. With no projects, offer **Add project**. There is no global chat.
- Add a display name and absolute or home-relative directory on the VPS. Allow an existing directory or explicit creation of a new directory. Show the resolved path before confirming. Reject duplicate canonical paths, missing parents, files and inaccessible directories. No repository discovery, cloning or automatic Git initialization.
- The project menu allows renaming and removing the registration. Removal leaves the directory and all Codex history intact. Confirm removal and explain that re-registering the directory restores access. Keep the registration while it has active PWA work or unresolved requests. If a directory disappears or its identity changes, show it as unavailable and require explicit reconnection before starting work there.
- On desktop, keep the collapsible project list, recent threads, title search and host connection indicator in the sidebar. On mobile, use a drawer and keep the project and thread names above the conversation. Show attention indicators on the closed drawer button and collapsed groups. Bring the active project into view. Load older results on demand.
- Use the mockup's restrained teal accents, light and dark palettes, legible code blocks and compact activity rows. Start with the device appearance and allow a local override. Give status icons accessible names, support keyboard navigation and keep the composer above the phone keyboard and safe area. Let the reader scroll up without snapping back on each event.

### Starting and continuing work

**New chat** opens a local draft in the chosen project. Typing, attaching an image, selecting a model or leaving the view creates no thread, sidebar row or durable draft. Require non-whitespace text for the first send. Only then create a persistent Codex thread and immediately submit its first turn. Display a new conversation in history once there is a real user message. Recover a partially started empty thread by its ID on a known failed first send. Hide empty artifacts and never delete Codex history as cleanup.

Use the fixed composer for text, pasted or dropped screenshots, the image picker and phone camera where available. Show removable previews. For the first version accept PNG, JPEG and WebP, up to four images and 10 MiB each, subject to tighter runtime limits. Explain unsupported formats and retain the draft on upload failure. Send image bytes only on submission through the authenticated service, using Codex image input. Bound request sizes and validate image content. Avoid durable duplicate uploads. Show past images when the protocol supplies them and a clear placeholder otherwise. Do not fetch arbitrary paths or remote images from a transcript.

Use **Enter** to send on desktop, **Shift+Enter** for a newline, and the send button on phones. Support multiline input and composition keyboards. Show Markdown, fenced code with copy controls, concise tool activity and expandable command output. Stream progress. Provide **Stop** for a running turn and label a follow-up during work **Steer**. An interruption is a request to stop and does not undo changes.

Use Codex's model list and supported reasoning efforts. Start from the effective VPS defaults or existing thread choices. Remember explicit selections per conversation across devices, apply them to the next normal turn and never rewrite the CLI configuration. If an option disappears, explain the change and show the effective choice. Steering leaves the current model unchanged.

**Optional suggestions.** After a successful turn, try the native prediction request only when available. Render a suggestion for the latest matching thread and turn only while the composer is empty and untouched. Tab or a tap inserts editable text. Typing or Escape dismisses it. Acceptance never sends. Drop late, failed or empty results silently. Make no additional chat turn or substitute model call. Skip this feature if the experimental request complicates the stable integration or fails a live compatibility check. [Composer predictions](https://learn.chatgpt.com/docs/features/composer-predictions)

### Concurrent work and requests

Different threads can work concurrently, even in one directory. Show a discreet warning if another known thread is active there. The owner can proceed immediately. Do not lock projects, impose an extra sandbox or create worktrees. A warning cannot detect every external process. Keep a single active turn per thread. If another device starts one first, refresh and let the owner decide whether to steer it.

| State | Owner experience |
| --- | --- |
| Working | Moving indicator with reduced-motion alternative, live output, Steer and Stop |
| Waiting for input | Prominent question indicator and an inline request with valid choices |
| Completed and unread | Dot until the owner views the result on either device |
| Failed or interrupted | Distinct label, last known output and explicit recovery action |
| Disconnected | Connection banner, preserved draft and stale status until resynchronized |

Show Codex command, file and permission approvals, user questions and MCP consent forms in their original context. Preserve all relevant scope, text, defaults and valid responses. Support simple typed fields and choices, including a required, initially unchecked consent boolean. Support explicit decline and cancellation. Never auto-approve, reinterpret a choice or turn a form into a chat message. For unsupported requests, explain the limitation and return an appropriate failure or cancellation.

Keep pending requests in the server process across browser disconnects while Codex still awaits an answer. Bind responses to the active process, thread and request ID. The first valid response wins. Notify all connected devices when resolved or expired. No request should remain actionable after a process restart.

## Approaches

| Approach | Trade-off |
| --- | --- |
| **A. One application service, selected by the owner** | One systemd user unit owns the web backend and one persistent Codex App Server child over standard input/output. Straightforward to install and monitor. Restarting the service can interrupt work. |
| B. Independent Codex daemon | A separate service and local socket could allow some web upgrades without stopping Codex. Adds lifecycle, reconnect and outstanding-request recovery work. Revisit only if independent upgrades matter. |

Use React and TypeScript with Vite for the browser, Node.js and TypeScript for the backend, SQLite for application state and WebSocket for live updates. Serve the built assets from the backend. No extra database service, application container or queue broker. Keep all Codex protocol translation in one backend module.

## How it works

### One owner, one host

Run under the same ordinary Linux user as the SSH CLI with the same home, Codex profile and tool paths. Set the service PATH explicitly, including the owner's local binary directory. Start after boot and keep running after logout. Initialize the App Server once and keep its pipes and subscriptions alive when the last device disconnects. Use the existing Codex sign-in, project trust, policies, plugins and skills. Omit sandbox, approval, tool and instruction overrides. Surface required SSH setup when login, trust or dependencies are missing.

Use a private HTTP listener reachable by the intended proxy. The reverse proxy terminates HTTPS and forwards same-origin HTTP and WebSocket traffic. Never publish a raw Codex endpoint. For a containerized proxy such as Caddy on a bridge network, verify the host-gateway mapping and private bind reachability before deployment. A container's loopback address belongs to the container.

### Source of truth and handoff

Codex owns messages, turns, tool history and IDs. List stored interactive threads by exact project working directory, including CLI and PWA sources explicitly. Filter out archived, internal agent and batch work. Use native pagination and refresh on reconnect, tab focus and project open. Match canonical directory identity and account for path aliases when filtering. Do not parse private session files. A nested directory is a different project.

Read stored history without starting a turn. Resume the same ID when the owner continues, refreshing from Codex before reusing a previously idle session. The CLI must also be able to resume a PWA conversation by ID. Include **Copy thread ID** for handoff, since CLI pickers may filter sources. Verify both directions with the installed CLI. An independently running CLI has its own live session. V1 supports sequential handoff of saved history and live sharing between PWA devices. Simultaneous control of the same turn in an independent SSH process is outside scope.

SQLite stores registrations, the password hash, revocable sessions, per-thread preferences and read markers, plus bounded operation metadata for reconnects. Keep conversation bodies, attachment data and CLI credentials out of this database. Use stable IDs to reconcile history with live events. The [Codex App Server reference](https://learn.chatgpt.com/docs/app-server) and the target installation's generated schemas define the protocol.

### Disconnects and failure

Use authenticated HTTP for snapshots, submissions and owner actions. Use one same-origin WebSocket per open client for activity, text deltas, pending requests and state changes. Expose a narrow application API. Validate project membership, thread identity, message size and request shape on the server. Never forward arbitrary client-selected Codex RPCs.

On reconnect, authenticate, subscribe, buffer events during the snapshot, then merge by process generation, sequence and item IDs. Reload the selected history, live partial output, thread states and pending requests. Resync on gaps. Reconnect with bounded backoff on network changes and foregrounding. Offline mode explains that a connection is needed. It never queues sends.

Give each submission a client operation ID. Serialize mutations per thread and deduplicate repeats, including first sends. Correlate Codex IDs as soon as available. If delivery is uncertain after a crash, reconcile with history and show the uncertainty before allowing a manual retry. Never blindly replay a send, approval or command.

If Codex exits, invalidate pending requests, mark affected turns as interrupted or unknown and reconnect with bounded retries. Preserve saved history, explain failures and expose a retry. A browser disconnect must never interrupt work. A service restart or reboot can. Warn the operator to finish active work before planned upgrades.

### Access and installation

Configure one password through a hidden SSH-side prompt. No registration or email recovery. Store a salted Argon2id hash using an established library. Rate-limit sign-in attempts, issue opaque random persistent sessions and store only token digests. Use host-only Secure, HttpOnly, SameSite cookies, an absolute expiry of 30 days, logout and SSH-side session revocation. A password reset revokes every session. Close expired or revoked sockets without canceling ongoing work.

Require the configured HTTPS origin for WebSocket upgrades and state-changing browser requests. Use CSRF protection and keep secrets out of URLs and logs. Treat terminal output, Markdown, form labels, filenames and links as untrusted. Disable raw HTML and unsafe URL schemes. Restrict resource loading to trusted sources. Access to this application carries the Codex user's machine privileges. These controls protect access and leave Codex's configured execution policy alone. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)

Provide a web app manifest, icons, standalone launch and install instructions. Cache only versioned public assets. Keep authenticated content, API responses and transcripts out of offline caches. Document setup, updates, rollback, proxy checks and recovery over SSH.

## Release checks

1. Use a disposable project to verify both CLI-to-PWA and PWA-to-CLI continuation with matching IDs, including returning to the PWA after another CLI turn. Confirm abandoned drafts create no history.
2. Start two tasks in one directory and another in a different project. Check the warning, independent progress, steering, interruption and per-thread model settings. Close all browsers mid-task and reconnect from a second device.
3. Break the connection mid-send and during a question. Recover without duplicate text or duplicate turns. Answer from two clients and verify only one decision reaches Codex. Restart the service and verify stale requests cannot execute.
4. Exercise a default-off consent form with a test MCP server. Check a real plugin handoff separately when the installed versions are compatible. Plugin upgrades and external assignments are separate from releasing the PWA.
5. Test the reference layouts, long output, touch and keyboard controls, image inputs and installed launch on desktop and phone. Check that unavailable predictions never block input. Verify the optional native request against a compatible account before enabling it.
6. Verify proxy-only reachability, login throttling, logout, expiry, revocation, cross-origin rejection and safe rendering of hostile transcript content. Confirm ordinary work continues after SSH logout.

## Boundaries and builder choices

Defer push notifications, inline diffs, passkeys and TOTP. Exclude general file or Git management, an interactive shell, arbitrary attachments, configuration screens, provider-specific controls, multiple owners and directory-free chats. Production deployment is a separate operator action.

The builder chooses maintained package versions, libraries, route names, schema migrations, buffering limits, test tools and packaging details. Validate the installed protocol before relying on optional fields. Core history, approval handling and continuity are release requirements. Suggestions are optional.
