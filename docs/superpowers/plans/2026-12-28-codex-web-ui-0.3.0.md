# Codex Web UI 0.3.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep delegated work actionable across devices, compact the composer and add reviewer defaults, local sound alerts and safely gated conversation naming.

**Architecture:** Extend the existing Fastify service and one persistent stdio App Server. Keep native identities and live callbacks in server memory, persist independent owner preferences in SQLite, and deliver sanitized state to React via the existing snapshots and sequenced socket. Share one ordered plan because ownership, live transitions, preferences and thread release affect multiple features.

**Tech Stack:** Node.js 24 LTS, npm, TypeScript, Fastify, node:sqlite, Zod, React, Vite, Vitest and Playwright (Chromium and mobile WebKit).

**Spec:** Read both the [release design](../specs/2026-12-28-codex-web-ui-0.3.0-design.md) and [delegated approvals companion](../specs/2026-12-28-delegated-approvals-and-permissions-design.md), approved together on 2026-12-28. Planning baseline 438425f, application baseline 562ecca.

## Global Constraints

- Implementation needs separate explicit approval. At execution read private checkout instructions first, preserve local changes, use Superpowers TDD and verification before completion. Use subagents only on owner request.
- Before changing protocol code, check installed CLI against 0.172.0 and regenerate standard and experimental JSON Schema and TypeScript in disposable signed-out homes using each generator's --help. Compare both delegation forms, source aliases, request menus, sampling and reviewer fields to the evidence in both specs. Stop dependent work on incompatible evidence. Never inspect session files.
- Keep Codex in charge of execution, native settings, history and permissions. One persistent child, sequential CLI handoff only after workers settle. No automatic answers, uncertain replays, hidden ordinary turns or shipping experimental opt-in without positive safety evidence.
- Enforce authenticated sockets, HTTP session, origin, CSRF, registration identity and current runtime at action time. No private data in URLs, logs, offline caches or new durable history. Use fake Codex, synthetic inputs and temporary databases only. No operational changes, production endpoints, live accounts, service restarts, pushing or deployment.
- Keep existing teal themes, licensed icons and notices, accessible keyboard and touch targets, inert mounted workspace and working desktop-to-phone handoff. No new dependencies planned. No push, passkeys, TOTP, inline diffs, full access, plugin management or worker transcripts.
- Use npm ci only in a fresh checkout. Run commands from the development root. Each test excerpt specifies assertions inside a named Vitest case or Playwright test. Use local setup from adjacent suites and extend tests/fixtures/fake-codex.mjs only with deterministic synthetic frames. Repeat red, minimal change and green separately for each behavior in a task. Commit only listed paths after inspecting the diff.

## Review Focus

1. A callback can be resolved while ancestry checks are pending. It must never become actionable afterward (tasks 1–2).
2. A worker can survive an interrupted parent and a second parent turn. Old Stop confirmations must never interrupt a newer turn (tasks 3–5).
3. An inherited default can change during resume or first-send recovery. Never dispatch under unreviewed routing (tasks 6–8).
4. Multiple tabs may reconnect with an old request while another is in Settings. No replay sounds or premature read markers (tasks 9–10, 15).
5. Sampling may finish after a new send, manual edit or device rename. Preserve the edit and the real turn's subscription (tasks 11–14).

---

## File and dependency map

- Tasks 1–5 own native worker attribution in src/server/codex, the shared activity projection, grouped requests and individual interruption. Keep Web UI presentation keys separate from native routing.
- Tasks 6–8 own the single migration, send contract, reviewer controls and Settings navigation. Task 6 reserves the naming preference so task 13 needs no second migration.
- Tasks 9–10 consume verified live transitions from tasks 2–5 and the Settings shell from task 8. Separate playback from event selection.
- Tasks 11–14 own the optional sampling transport, lifecycle, eligibility and editable suggestions. They consume tasks 3 and 6. The default runtime stays standard. Synthetic success paths must be testable even if release enablement is blocked.
- Tasks 15–16 verify the integrated release. File lists below include tests and proposed new files. Paths prefixed with + are new. Other paths exist at baseline or come from earlier tasks. Before each scoped commit, stage only the intended paths with git add -- followed by the paths in that task. Omit unchanged files.

### Task 1 · Verify a bounded worker tree

**Files** `+src/server/codex/agents.ts`, `src/server/codex/turns.ts`, `src/server/routes.ts`, `+tests/server/agents.test.ts`, `tests/fixtures/fake-codex.mjs`

**Interfaces** Consume Rpc, Frame and confirmed web turns. Produce createAgents(app: FastifyInstance) with root(rpc: Rpc, target: Target, turnId: string): void, observe(rpc: Rpc, frame: Frame): void and verify(rpc: Rpc, threadId: string, turnId: string | null): Promise<AgentOrigin | null>. AgentOrigin contains target: Target, depth: number and the string fields threadId, turnId, parentId, rootTurnId and agentToken.

- [ ] **Red** Add “verifies nested and reordered spawns only under a web root” with these checkpoints.

```ts
expect(origin?.target).toEqual(root)
expect(origin?.depth).toBe(2)
expect(unlinked).toBeNull()
```

- [ ] Add cases for the same contract. Fixture both completed collabAgentToolCall spawnAgent and subAgentActivity with agentThreadId, including child start before metadata, missing thread/started, absent names, sibling collisions and reused workers. Reject spoofed sender, conflicting source aliases, cross-project links, cycles, wrong depth/session, CLI-only workers and old generations.
- [ ] Run `npm test -- tests/server/agents.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Register a root only on confirmed web ownership. Join verified spawn items to metadata-only thread/read without child resume. Check parentThreadId, source.subAgent.thread_spawn.parent_thread_id, depth, session, cwd and registration each hop. Accept alternate spellings only after independent verification. Never infer lineage from nickname, path or prompt.
- [ ] Bound each generation to 128 retained worker nodes, depth 8, 8 concurrent metadata reads and 3 seconds admission time. Reserve capacity for core RPCs. Retain active ancestry and pending work, drop unverified overflow with a warning and hold read slots until settlement or runtime replacement. Test saturation and exit.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Verify delegated ancestry against native metadata" -- src/server/codex/agents.ts src/server/codex/turns.ts src/server/routes.ts tests/server/agents.test.ts tests/fixtures/fake-codex.mjs`.

### Task 2 · Route exactly one native answer

**Files** `src/server/codex/requests.ts`, `src/server/codex/agents.ts`, `src/server/codex/approval-ids.ts`, `src/server/routes.ts`, `src/shared/events.ts`, `tests/server/requests.test.ts`, `tests/server/command-approval.test.ts`, `tests/fixtures/approval.ts`

**Interfaces** Consume verify and existing RequestKey, Decision and Pending. Extend Pending with optional source: {agentToken: string, label: string, via?: string, task?: string}. Keep RequestKey targeted at the parent. Extend answer(key: RequestKey, decision: Decision, valid: () => boolean, agentToken?: string): Promise<void>. Require the delegated answer body to echo the displayed source agentToken, validate it against the held entry and reject missing or mismatched echoes. Root answers keep their current shape.

- [ ] **Red** Add “resolves a held child callback before verification and never resurrects it” with these checkpoints.

```ts
expect(pending).toHaveLength(0)
expect(replies).toHaveLength(0)
```

- [ ] Add cases for the same contract. Test two siblings answered in reverse, number 7 versus string '7', replay, duplicate IDs, wrong parent, concurrent devices and removal during await. Exercise command, file, permissions, supported MCP forms including null turn IDs, and future valid user input. Retain untracked-child regression, unknown shape and unsupported terminal rejection.
- [ ] Run `npm test -- tests/server/requests.test.ts tests/server/command-approval.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Claim typed ID in the current generation before async work. Track originating child thread, turn, item and native reply separately from verified parent and opaque browser token. Fence confirmation, resolution, completion and exit during admission. Require exactly one live association for nullable MCP turns. Revalidate session and origin immediately before atomic consumption.
- [ ] Keep existing response validators, exact native menu order and amendments. Test missing/null/empty/invalid menus, malformed scope and failed writes. Expire stale requests, never retry uncertain answers. Preserve bounded explanations and synchronized explicit dismissal. Reject unverifiable callbacks via existing error and warning paths without leaking details.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Route verified child requests through parent controls" -- src/server/codex/requests.ts src/server/codex/agents.ts src/server/codex/approval-ids.ts src/server/routes.ts src/shared/events.ts tests/server/requests.test.ts tests/server/command-approval.test.ts tests/fixtures/approval.ts`.

### Task 3 · Reconcile activity independently of parent work

**Files** `+src/shared/agents.ts`, `src/shared/events.ts`, `src/server/codex/agents.ts`, `src/server/codex/requests.ts`, `src/server/codex/turns.ts`, `src/server/live.ts`, `src/server/app.ts`, `tests/server/agents.test.ts`, `tests/server/live.test.ts`

**Interfaces** Produce AgentView {agentToken: string, turnToken: string, label: string, via?: string, role?: string, task?: string, state: 'working'|'waiting'|'stopping'|'unknown'} and Activity {target: Target, agents: AgentView[], parent: 'working'|'completed'|'interrupted'|'failed'|'unknown'}. Expose activity(): Activity[] and busy(projectId: string): boolean on the registry. Snapshot.activity defaults to [] and change {type:'activity', value: Activity} replaces one target, removing empty entries.

- [ ] **Red** Add “retains a waiting grandchild across unsubscribe and a second parent turn” with these checkpoints.

```ts
expect(after.pending[0].token).toBe(before.pending[0].token)
expect(after.activity[0].agents).toHaveLength(1)
```

- [ ] Add cases for the same contract. Test interrupted root, ordinary unsubscribe, ancestor closure, independently closed child, delayed verification and resync with buffered changes. Verify off-page parent, no child summaries, deltas or history, no stale controls on runtime loss and no project removal during worker activity.
- [ ] Run `npm test -- tests/server/agents.test.ts tests/server/live.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Separate active status from retained ancestry. On ancestor thread/closed withdraw dependent controls and reverify the same callback and chain, mint fresh tokens only on success. On worker closure, invalidation or expiry remove affected controls. Never infer termination from parent release. Keep ordinary snapshots nonblocking.
- [ ] Publish sanitized labels, stable neutral ordinals for collisions and verified short context only. Track pending counts separately from workers. Filter stale generations, clear on project/runtime loss and use existing envelope gap recovery. Include verified workers in project busy checks without blocking valid parent follow-ups.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Keep worker activity live across parent lifecycle changes" -- src/shared/agents.ts src/shared/events.ts src/server/codex/agents.ts src/server/codex/requests.ts src/server/codex/turns.ts src/server/live.ts src/server/app.ts tests/server/agents.test.ts tests/server/live.test.ts`.

### Task 4 · Interrupt an individual worker safely

**Files** `src/shared/agents.ts`, `src/server/codex/agents.ts`, `src/server/routes.ts`, `src/web/client.ts`, `tests/server/agents.test.ts`, `tests/server/auth.test.ts`

**Interfaces** Consume AgentView. Produce AgentStop = Target & {generation: string, agentToken: string, turnToken: string}, stopAgent(input: AgentStop, valid: () => boolean): Promise<void> and POST /api/agents/stop with a matching client call stopAgent(input: AgentStop): Promise<void>.

- [ ] **Red** Add “rejects an old stop after a worker starts another turn” with these checkpoints.

```ts
expect(stale.statusCode).toBe(409)
expect(interrupts).toEqual([{threadId: childId, turnId: firstTurn}])
```

- [ ] Add cases for the same contract. Race double Stop, completion during validation, session loss, forged target, pending approval, transport loss and new child turn. Assert zero approval replies and zero interrupts for descendants or parent.
- [ ] Run `npm test -- tests/server/agents.test.ts tests/server/auth.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Resolve opaque tokens server-side, recheck verified generation, project, chain and turn, then claim once before turn/interrupt. An acknowledgement leaves stopping visible until native termination. Track uncertainty, resync and require fresh user action after reconciliation.
- [ ] Publish transitions through task 3. Keep existing parent Stop unchanged. Verify auth, origin and CSRF rejection and stale confirmation invalidation across devices.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Fence individual worker interruptions by native turn" -- src/shared/agents.ts src/server/codex/agents.ts src/server/routes.ts src/web/client.ts tests/server/agents.test.ts tests/server/auth.test.ts`.

### Task 5 · Present activity and grouped approvals

**Files** `+src/web/AgentActivity.tsx`, `+src/web/RequestGroup.tsx`, `src/web/App.tsx`, `src/web/Conversation.tsx`, `src/web/Composer.tsx`, `src/web/RequestForm.tsx`, `src/web/CommandApproval.tsx`, `src/web/Navigation.tsx`, `src/web/ApprovalWarnings.tsx`, `src/web/workspace.ts`, `src/web/theme.css`, `tests/web/conversation.test.tsx`, `+tests/web/agents.test.tsx`

**Interfaces** Consume Activity, Pending and AgentStop. Produce AgentActivity({activity, pending, stop, review}: {activity: Activity, pending: Pending[], stop: (input: AgentStop) => Promise<void>, review: (token: string) => void, generation: string}): React.ReactElement | null and RequestGroup({requests, focusToken, ...actions}: RequestGroupProps) with RequestGroupProps = Omit<RequestProps, "request"|"fileSummary"> & {requests: Pending[], focusToken?: string, summaryFor: (request: Pending) => string|undefined}.

- [ ] **Red** Add “keeps sibling edits while reviewing the earliest unanswered card” with these checkpoints.

```ts
expect(screen.getByText(/2 agents still active/)).toBeVisible()
expect(firstInput).toHaveValue('draft')
```

- [ ] Add cases for the same contract. Test duplicated labels, nested via text, parent request, multiple pending per worker, focus from Settings, prior turn outside history, collapse, reverse answers and persistent confirmation Back. Test unknown status, stale tokens, Escape and interrupted parent with worker follow-up warning.
- [ ] Run `npm test -- tests/web/conversation.test.tsx tests/web/agents.test.tsx`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Place a collapsed, scrollable strip immediately above composer. Hide when empty. Separate parent outcome, verified worker and request counts. Offer Review and confirmed Stop agent naming the worker and warning that changes remain and other agents may continue. Preserve Steer and parent Stop.
- [ ] Group amber transcript cards by parent and token. Keep forms mounted or preserve keyed edits, advance after confirmed resolution without stealing focus. Pass the displayed agentToken through the answer action in workspace.ts. Keep single-click temporary/session choices and explicitly confirmed persistent rules. Route sidebar, phone and Settings attention to the exact card. Preserve unread, scroll and warning behavior.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Show delegated activity and independent approval cards" -- src/web/AgentActivity.tsx src/web/RequestGroup.tsx src/web/App.tsx src/web/Conversation.tsx src/web/Composer.tsx src/web/RequestForm.tsx src/web/CommandApproval.tsx src/web/Navigation.tsx src/web/ApprovalWarnings.tsx src/web/workspace.ts src/web/theme.css tests/web/conversation.test.tsx tests/web/agents.test.tsx`.

### Task 6 · Migrate independent owner preferences

**Files** `+src/shared/preferences.ts`, `+src/server/preferences.ts`, `src/server/store.ts`, `src/server/routes.ts`, `src/server/live.ts`, `src/shared/events.ts`, `tests/server/release.test.ts`, `+tests/server/preferences.test.ts`, `tests/server/live.test.ts`

**Interfaces** Produce OwnerSettings {reviewer: Preference, naming: {enabled: boolean, revision: number}} using shared/reviewer.ts. createPreferences(db: DatabaseSync) exposes get(): OwnerSettings and set(change: PreferenceEdit): OwnerSettings where PreferenceEdit is {key:'reviewer', choice: Reviewer|null, revision: number} | {key:'naming', enabled: boolean, revision: number}. POST /api/preferences returns OwnerSettings. Snapshot.preferences and change {type:'preferences', value: OwnerSettings} carry committed values.

- [ ] **Red** Add “upgrades schema 7 without changing explicit reviewer choices” with these checkpoints.

```ts
expect(version).toBe(8)
expect(initial).toEqual({reviewer:{choice:null,revision:0},naming:{enabled:false,revision:0}})
```

- [ ] Add cases for the same contract. Create genuine v7 backup before opening v8, retain v6 upgrade coverage by dropping new table in downgrade fixture, verify owner, projects, reviewer_choices, revisions, invalidation trigger, reopen and restore in a different temporary directory. Race equal revisions and unrelated edits, invalid payloads, stale session, missing CSRF and lost response.
- [ ] Run `npm test -- tests/server/release.test.ts tests/server/preferences.test.ts tests/server/live.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Add one singleton owner_settings row in migration 8. Validate choices and nonnegative independent revisions. Compare and increment only the edited preference synchronously, reject stale writes with 409. Do not mix owner and per-registration state.
- [ ] Decorate service before turns. Publish only successful writes, merge by field revision, read current snapshot on uncertainty without retry. Until task 11 supplies a verified gate reject attempts to enable naming while allowing disable. Exercise two connected clients.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Store synchronized independently versioned owner preferences" -- src/shared/preferences.ts src/server/preferences.ts src/server/store.ts src/server/routes.ts src/server/live.ts src/shared/events.ts tests/server/release.test.ts tests/server/preferences.test.ts tests/server/live.test.ts`.

### Task 7 · Fence reviewer intent through dispatch

**Files** `src/shared/api.ts`, `src/shared/reviewer.ts`, `src/server/codex/turns.ts`, `src/server/codex/reviewer.ts`, `src/server/operations.ts`, `src/server/routes.ts`, `src/web/drafts.ts`, `src/web/workspace.ts`, `tests/server/reviewer.test.ts`, `tests/server/turns.test.ts`, `tests/server/images.test.ts`, `tests/web/composer.test.tsx`

**Interfaces** Consume OwnerSettings.reviewer and Preference. Produce resolveReviewer(local: Preference, global: Preference): Reviewer | null and extend Send with defaultReviewerRevision?: number for inheriting normal sends only. Preserve existing reviewerRevision, draftReviewer and expectedTurnId semantics.

- [ ] **Red** Add “refuses a changed inherited reviewer after async resume” with these checkpoints.

```ts
expect(response.statusCode).toBe(409)
expect(startCalls).toHaveLength(0)
expect(draft.text).toBe('keep me')
```

- [ ] Add cases for the same contract. Run server and UI assertions in their respective suites. Test JSON and multipart, explicit matching default, stale local choice, first create, known empty retry, legacy payload, opId reuse under changed revisions, managed restriction, unsupported reviewer and steering.
- [ ] Run `npm test -- tests/server/reviewer.test.ts tests/server/turns.test.ts tests/server/images.test.ts tests/web/composer.test.tsx`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Capture reviewed revisions at click. Require thread revision for existing normal sends and global revision for inheritance. Allow omitted legacy revision only if provably equivalent at untouched revision zero. Require a refresh for incompatible clients, including clients that cannot display the source of a delegated request. Gate child actions on the current client contract without weakening parent-only legacy safety. Reject ambiguous combinations before execution. Include relevant fields in operation identity while retaining prior receipt lookup and avoiding replay on old fingerprints. The existing operations.begin already fingerprints the parsed action. Keep that behavior, and ensure a revised first-send preference cannot evade a previous unresolved first-send check. Require review of ambiguous pre-upgrade receipts.
- [ ] Recheck after asynchronous authorization, catalog, create and resume immediately before dispatch. Send approvalsReviewer user or auto_review only on normal turn/start, omit for native inheritance or steering. Never retry with a different value. On conflict retain text, images and explicit choice, refresh routing and require deliberate send. Keep active, pending and descendant routing intact.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Bind normal sends to reviewed local and global routing" -- src/shared/api.ts src/shared/reviewer.ts src/server/codex/turns.ts src/server/codex/reviewer.ts src/server/operations.ts src/server/routes.ts src/web/drafts.ts src/web/workspace.ts tests/server/reviewer.test.ts tests/server/turns.test.ts tests/server/images.test.ts tests/web/composer.test.tsx`.

### Task 8 · Compact composer and Permissions

**Files** `src/web/ReviewerControl.tsx`, `src/web/Composer.tsx`, `src/web/ModelPicker.tsx`, `src/web/drafts.ts`, `src/web/Settings.tsx`, `src/web/App.tsx`, `src/web/theme.css`, `tests/web/composer.test.tsx`, `tests/web/settings.test.tsx`

**Interfaces** Consume resolveReviewer, ReviewerState and POST /api/preferences. Add Permissions({settings, current, save}: {settings: OwnerSettings, current?: ReviewerState, save: (edit: PreferenceEdit) => Promise<void>}): React.ReactElement. Preserve Settings.Section navigation.

- [ ] **Red** Add “keeps explicit matching overrides and confirms only entry into global automatic review” with these checkpoints.

```ts
expect(checkbox).toBePartiallyChecked()
expect(save).not.toHaveBeenCalled()
expect(menuItems).toHaveLength(3)
```

- [ ] Add cases for the same contract. Test mixed native state then click, user and auto toggles, cancellation, offline restrictions, clearing overrides, drafts, observation versus next turn, keyboard navigation and stale saves. Verify the currently selected chat is described in Permissions.
- [ ] Run `npm test -- tests/web/composer.test.tsx tests/web/settings.test.tsx`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Place Permissions after Appearance. Order choices Use Codex default, Ask for approval, Approve for me. Confirm entry into global automatic review and explain inherited native automatic behavior, affected conversations, prior overrides and active work.
- [ ] Right-align Approve for me and a separate chevron on the model/effort row. Mixed first click selects automatic. Menu checks exactly one of Use Settings default, Ask for approval or Approve for me. Display inherited value, remove permanent help and reset, keep accessible descriptions and errors. Truncate model first and wrap at extreme widths.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Compact reviewer controls and explain global defaults" -- src/web/ReviewerControl.tsx src/web/Composer.tsx src/web/ModelPicker.tsx src/web/drafts.ts src/web/Settings.tsx src/web/App.tsx src/web/theme.css tests/web/composer.test.tsx tests/web/settings.test.tsx`.

### Task 9 · Select and coordinate live sound events

**Files** `+src/web/notifications.ts`, `src/web/workspace.ts`, `src/web/App.tsx`, `src/shared/events.ts`, `src/server/live.ts`, `src/server/codex/agents.ts`, `+tests/web/notifications.test.ts`, `tests/server/live.test.ts`

**Interfaces** Consume verified worker transitions, parent turn outcomes and existing request changes. Produce Cue {id: string, kind: 'done'|'attention'|'worker', target: Target|null, alias: string|null} and createNotifier(play: () => Promise<void>, preferences: () => {done:boolean, attention:boolean, worker:boolean, awayOnly:boolean}) with live(cue: Cue): void, viewing(target: Target|null): void and close(): void. Carry transient change {type:'cue', value: Cue} with stable opaque ID per runtime and occurrence. Never persist it in Snapshot.

- [ ] **Red** Add “plays once across two tabs and stays silent for catch-up” with these checkpoints.

```ts
expect(tabA.mock.calls.length+tabB.mock.calls.length).toBe(1)
expect(replayed).not.toHaveBeenCalled()
```

- [ ] Add cases for the same contract. Inject fake clocks and channels. Cover repeated worker events, parent finishing first, new request versus refreshed token, failure plus warning, intentional Stop, closing leader, unavailable coordination, resync, hidden tab, Settings and unassigned warnings. No read marker from playback.
- [ ] Run `npm test -- tests/web/notifications.test.ts tests/server/live.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Emit once at authoritative transitions for successful normal parent and verified worker turns, new requests, compatibility warnings and terminal failures needing review. Suppress intentional interruption, already resolved work, sampling and refresh. Pass only freshly applied in-sequence live cues through workspace, ignoring replay and hydration. Preserve cursor advancement. Send an opaque runtime-scoped conversation alias with each targeted cue. Tabs compare the target locally, then share only the event ID, alias and visibility vote. On unavailable coordination keep manual Preview usable.
- [ ] Use same-origin BroadcastChannel with opaque event IDs and tab readiness/visibility votes, no prompts or names. Keep a single player lease across the full coordination window so a late tab cannot replay a just-finished cue. Elect a single ready player using Web Locks and short-lived deduplication shared by channel. Coalesce for 250 ms with attention priority. Count any focused visible uncovered parent as viewed, treat global warnings as attention. Fail silent on ambiguous coordination. Dispose on logout and drop missed cues.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Coordinate fresh notification cues across tabs" -- src/web/notifications.ts src/web/workspace.ts src/web/App.tsx src/shared/events.ts src/server/live.ts src/server/codex/agents.ts tests/web/notifications.test.ts tests/server/live.test.ts`.

### Task 10 · Add device-local sound settings and playback

**Files** `+src/web/NotificationSettings.tsx`, `+src/web/sounds.ts`, `src/web/notifications.ts`, `src/web/App.tsx`, `src/web/Settings.tsx`, `src/web/theme.css`, `tests/web/notifications.test.ts`, `tests/web/settings.test.tsx`, `+src/web/sounds/default.wav`, `+src/web/sounds/boop.wav`, `src/server/app.ts`

**Interfaces** Consume createNotifier. Produce SoundPrefs {sound:'none'|'default'|'boop', volume:number, done:boolean, attention:boolean, worker:boolean, awayOnly:boolean}, readSounds(): SoundPrefs, saveSounds(value: SoundPrefs): void and playSound(value: SoundPrefs): Promise<void>.

- [ ] **Red** Add “starts silent and replaces an explicit preview at the selected volume” with these checkpoints.

```ts
expect(readSounds()).toEqual({sound:'none',volume:40,done:true,attention:true,worker:false,awayOnly:false})
expect(previous.stop).toHaveBeenCalledTimes(1)
```

- [ ] Add cases for the same contract. Use synthetic decoded buffers in tests. Exercise blocked storage, corrupted values, storage events, 0 and 100%, selecting without playback, disabled controls, preview ignoring event filters, suspended context, missing recording and rejected playback.
- [ ] Run `npm test -- tests/web/notifications.test.ts tests/web/settings.test.tsx`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Provide No sound, Default and Boop, labelled volume and Preview, three independent event toggles and Always versus Only when I’m away from the chat. Explain open app and background limits. Store only validated preferences in this browser profile. Retain subordinate settings while muted and sync tabs. Clear audio resources on logout.
- [ ] Use Web Audio with bundled local bytes, embedded within the application bundle via Vite ?inline imports decoded once. No external fetch at alert time, browser voices or private service worker data. Expose status and deliberate test after failure. Obtain the actual original chime and generated spoken recording through authorized transfer, verify provenance and levels, and obtain owner listening approval before including Boop. If unavailable, test disabled state and commit controls separately without absent imports or fake assets. Mark asset acceptance incomplete and block final release until both sounds pass.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only present, reviewed files from the list, excluding any missing assets with `git commit -m "Add device-local notification choices and deliberate playback" -- src/web/NotificationSettings.tsx src/web/sounds.ts src/web/notifications.ts src/web/App.tsx src/web/Settings.tsx src/web/theme.css tests/web/notifications.test.ts tests/web/settings.test.tsx src/server/app.ts`. Include the two WAV paths explicitly in the commit when verified. If pending, add a separate asset commit after sign-off and repeat the playback tests.

### Task 11 · Gate optional sampling and expose cancellation

**Files** `src/server/codex/transport.ts`, `src/server/codex/protocol.ts`, `+src/server/codex/sampling.ts`, `src/server/routes.ts`, `src/server/live.ts`, `src/shared/events.ts`, `tests/server/turns.test.ts`, `tests/server/transport.test.ts`, `+tests/server/sampling.test.ts`, `tests/fixtures/fake-codex.mjs`

**Interfaces** Extend Rpc with optional sample(params: {threadId:string, expectedTurnId:string, prompt:string, disableMcp:true}): {id:number, result:Promise<unknown>}. Produce samplingAvailable(rpc: Rpc): boolean and Snapshot.titlesAvailable default false, refreshed with runtime changes. Call thread/sample/cancel with {requestId:id}.

- [ ] **Red** Add “keeps standard initialization and native predictions off on an unverified runtime” with these checkpoints.

```ts
expect(hello.params).not.toHaveProperty('capabilities.experimentalApi')
expect(sampleCalls).toHaveLength(0)
expect(predictionCalls).toHaveLength(0)
```

- [ ] Add cases for the same contract. Test verified synthetic connection, stale ID, null text, tool intent, cancellation races, unsupported method, runtime exit and late response without breaking ordinary RPCs. Exercise experimental command payloads against exact native choices. Check -32600 and -32601 prediction evidence never enables suggestions.
- [ ] Run `npm test -- tests/server/turns.test.ts tests/server/transport.test.ts tests/server/sampling.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Extract ID allocation from Connection.call so a sample owns a distinct cancellable RPC ID. Keep the pending response mapped until settlement or exit. Limit optional samples to two and keep cancellation independent of turn/interrupt. Select capability at initialization only. Never let a browser supply the prompt, capability or provider.
- [ ] Default production gate closed. Permit only a separately evidenced exact CLI/provider/configuration combination verified before initialization, otherwise leave production standard. Simulate the verified branch through test injection only. Require entitlement, schema, action exclusion including hosted tools, hooks, MCP, history, inherited context and approval regression evidence before enabling. No exploratory startup requests, automatic upgrades, toggle-driven restart or fallback. Surface unavailable and allow preference withdrawal.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Keep sampling capability isolated and cancellable" -- src/server/codex/transport.ts src/server/codex/protocol.ts src/server/codex/sampling.ts src/server/routes.ts src/server/live.ts src/shared/events.ts tests/server/turns.test.ts tests/server/transport.test.ts tests/server/sampling.test.ts tests/fixtures/fake-codex.mjs`.

### Task 12 · Coordinate safe suggestions and thread release

**Files** `+src/server/codex/titles.ts`, `src/server/codex/sampling.ts`, `src/server/codex/history.ts`, `src/server/codex/turns.ts`, `src/server/codex/names.ts`, `src/server/routes.ts`, `src/shared/names.ts`, `+tests/server/titles.test.ts`, `tests/server/history.test.ts`, `tests/server/turns.test.ts`, `src/server/codex/requests.ts`

**Interfaces** Consume task 11 and task 3. Produce TitleResult = {status:'suggested', title:string} | {status:'abstained'|'unavailable'|'stale'|'busy'}. createTitles(app: FastifyInstance) exposes suggest(target: Target, expectedName: string|null, requestId: string, valid: () => boolean): Promise<TitleResult> and invalidate(target: Target): void. POST /api/threads/suggest-title accepts only Target, expectedName and a fresh UUID requestId. POST /api/threads/cancel-title accepts Target and requestId for the same authenticated session.

- [ ] **Red** Add “allows a new send through while a delayed sample loses ownership” with these checkpoints.

```ts
expect(result.status).toBe('stale')
expect(interrupts).toHaveLength(0)
expect(releasedNewTurn).toBe(false)
```

- [ ] Add cases for the same contract. Test old selected thread resume, failed or active latest turn, workers, pending request, crossed session IDs, membership loss, hidden tool callback, malformed result, secret, multiline or markup title, title changed midflight, null, abstention and cancellation after timeout.
- [ ] Run `npm test -- tests/server/titles.test.ts tests/server/history.test.ts tests/server/turns.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Require an idle verified loaded source with latest successful expectedTurnId, current native name and no unresolved mutations. Use independent sampling leases keyed by runtime, registration, thread and request. Resume unloaded parents only under sequential handoff checks. Do not retain exclusive history reservation through inference. Preempt on send and release only the matching lease, leaving subsequent turns and workers intact.
- [ ] Use a fixed server prompt treating inherited context as data. Request a plain subject in the conversation language, normally 3–8 words or natural equivalent, no private details, or abstain. Strictly parse a single {title:string|null} result, reject controls, unsafe content and over 120 Unicode code points. Check sourceTurnId, lease, name and session again. Cancel at 15 seconds, never retry or log content. Return suggestions only to the requesting dialog.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Isolate title suggestions from active conversation ownership" -- src/server/codex/titles.ts src/server/codex/sampling.ts src/server/codex/history.ts src/server/codex/turns.ts src/server/codex/names.ts src/server/routes.ts src/shared/names.ts tests/server/titles.test.ts tests/server/history.test.ts tests/server/turns.test.ts src/server/codex/requests.ts`.

### Task 13 · Enroll new chats for bounded automatic naming

**Files** `src/server/codex/titles.ts`, `src/server/codex/turns.ts`, `src/server/codex/history.ts`, `src/server/codex/names.ts`, `src/server/routes.ts`, `tests/server/titles.test.ts`, `tests/server/history.test.ts`, `tests/server/turns.test.ts`

**Interfaces** Extend createTitles with enroll(target: Target, rpc: Rpc, revision: number): void and completed(target: Target, rpc: Rpc, turnId: string): void. Reuse names.save(input: RenameInput, valid: () => boolean): Promise<RenameResult> inside its existing serialized queue.

- [ ] **Red** Add “counts three distinct successful exchanges and never attempts a fourth” with these checkpoints.

```ts
expect(sampledTurnIds).toEqual(['t2','t3'])
expect(nameWrites).toHaveLength(1)
expect(nameWrites[0].name).toBe('Backup retention review')
```

- [ ] Add cases for the same contract. Use a greeting, abstention, meaningful exchange and follow-up. Also test three abstentions and no fourth call, multilingual context, opt-in during creation, off then on, duplicate completion, tool-only reply, early completion before submit acknowledgement, browser disconnect, busy worker, eviction, manual priority, native external name and uncertain write.
- [ ] Run `npm test -- tests/server/titles.test.ts tests/server/history.test.ts tests/server/turns.test.ts`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Enroll only new top-level web first nonblank sends with continuous opt-in through creation. Keep at most 256 in-memory enrollments, expire after 24 hours or loss of identity. Never reconstruct on reconnect. Deduplicate confirmed completed normal turns before eligibility checks. Failed or interrupted turns and separate steering events do not increment the count. Skip busy or weak context without polling or backfill.
- [ ] Schedule before ordinary release without awaiting inference. Check user and assistant subject evidence locally without storing transcripts. Issue at most one sample per eligible turn. Revalidate opt-in revision, identity, latest turn, idle state and absent native name inside the queue with expectedName null. Stop on success, revocation, conflict, failed or uncertain delivery or exhaustion. Preserve normal native updates, re-read without replay and never override explicit names. Invalidate pending auto work on explicit manual suggestion or rename submission, even before a native write. Do not equate opening an editor on another device with a saved manual name.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Bound automatic naming to eligible new web conversations" -- src/server/codex/titles.ts src/server/codex/turns.ts src/server/codex/history.ts src/server/codex/names.ts src/server/routes.ts tests/server/titles.test.ts tests/server/history.test.ts tests/server/turns.test.ts`.

### Task 14 · Expose Conversations settings and editable suggestions

**Files** `src/web/Settings.tsx`, `src/web/RenameConversation.tsx`, `src/web/App.tsx`, `src/web/workspace.ts`, `src/web/client.ts`, `src/web/theme.css`, `tests/web/settings.test.tsx`, `tests/web/navigation.test.tsx`, `+tests/web/titles.test.tsx`, `tests/web/composer.test.tsx`

**Interfaces** Consume OwnerSettings.naming, titlesAvailable, TitleResult and task 12 routes. Add suggestTitle(target: Target, expectedName: string|null, requestId: string, signal: AbortSignal): Promise<TitleResult> and cancelTitle(target: Target, requestId: string): Promise<void>.

- [ ] **Red** Add “preserves a typed suggestion when another device renames and Enter is pressed” with these checkpoints.

```ts
expect(input).toHaveValue('My edit')
expect(save).not.toHaveBeenCalled()
expect(screen.getByText('Save over newer name')).toBeVisible()
```

- [ ] Add cases for the same contract. Test automation off with manual generation, explicit save, regenerate and one-step undo, Escape, switch, editing before reply, repeated conflicts, busy and unavailable reasons, late cancellation, unsent draft and normal Tab.
- [ ] Run `npm test -- tests/web/settings.test.tsx tests/web/navigation.test.tsx tests/web/titles.test.tsx tests/web/composer.test.tsx`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Order sections Appearance, Permissions, Conversations, Notifications, Subscription, Installed plugins, About. Show Automatically name new conversations with scope, first three successful exchanges, opt-in and additional usage. Offer disable even when unavailable. Keep Prompt predictions visibly off and disabled with reason. No extra inference or Tab binding.
- [ ] Keep pencil and existing plain rename. Add Generate title, progress, Regenerate, Undo and usage note. Cancel by request ID on supersession and invalidate local edit generation. Only Save or Enter writes, except conflicts require Use newer name or explicit Save over newer name with another fresh check. Preserve off-page, sidebar, search and cross-device reconciliation.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Review generated titles in the existing rename dialog" -- src/web/Settings.tsx src/web/RenameConversation.tsx src/web/App.tsx src/web/workspace.ts src/web/client.ts src/web/theme.css tests/web/settings.test.tsx tests/web/navigation.test.tsx tests/web/titles.test.tsx tests/web/composer.test.tsx`.

### Task 15 · Exercise desktop and phone continuity

**Files** `+tests/e2e/workspace-030.spec.ts`, `tests/e2e/fixture.ts`, `tests/fixtures/fake-codex.mjs`, `tests/e2e/continuity.spec.ts`, `tests/e2e/workspace-020.spec.ts`, `tests/e2e/pwa.spec.ts`

**Interfaces** Consume production HTTP, WebSocket and UI contracts through fixture.ts start, device and select. Add deterministic synthetic sibling, nested, delayed-sample and failure scenarios only to the fixture. No test-only production endpoints.

- [ ] **Red** Add “answers a waiting worker once after closing desktop and reopening on phone” with these checkpoints.

```ts
await expect(phone.getByText('Allow once',{exact:true})).toHaveCount(1)
await phone.getByRole('button',{name:'Allow once',exact:true}).tap()
expect(nativeReplies).toHaveLength(1)
```

- [ ] Add cases for the same contract. Observe the fixture’s native reply after tapping with a bounded Playwright poll before asserting its final count. Use a fixture with one outstanding command at handoff. Preserve original desktop and desktop-to-phone pwd cases with one completed command. Add concurrent reverse sibling answers, nested Stop, stale confirmations, parent follow-up, two devices racing, Settings during work and retained explanations. Hold fixture replies deterministically.
- [ ] Run `npm run build && npm run test:e2e -- tests/e2e/workspace-030.spec.ts tests/e2e/continuity.spec.ts tests/e2e/workspace-020.spec.ts tests/e2e/pwa.spec.ts`. Expect the new browser scenario to fail on missing integrated behavior or fixture evidence. If the integrated path already passes, record it as characterization. Never break working code to force red.
- [ ] Test global edit versus explicit override and inherited multipart draft, Settings navigation, hidden unread state, attachments, scroll and focus. Simulate overlapping tabs, blocked audio, no replay, three-exchange cutoff, old-chat manual suggestion, stale search and external rename. Exercise both disabled and verified synthetic capability paths.
- [ ] Assert no horizontal page overflow at 320 and 389 CSS pixels and desktop, both themes, long labels, touch, keyboard and readable statuses. Confirm no private data in caches, logs, URLs or browser storage. Keep old regressions, adapt only changed UI selectors. Fix uncovered behavior at its owning task with a focused failing test first.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Exercise 0.3.0 continuity with synthetic desktop and phone sessions" -- tests/e2e/workspace-030.spec.ts tests/e2e/fixture.ts tests/fixtures/fake-codex.mjs tests/e2e/continuity.spec.ts tests/e2e/workspace-020.spec.ts tests/e2e/pwa.spec.ts`.

### Task 16 · Verify release identity and recovery

**Files** `package.json`, `package-lock.json`, `tests/server/release.test.ts`, `tests/server/transport.test.ts`, `tests/web/settings.test.tsx`, `README.md`, `docs/operations.md`

**Interfaces** Consume schema 8 and installed package metadata through existing clientInfo, About and service version lookup. Produce package version 0.3.0 and a release evidence checklist in docs/operations.md.

- [ ] **Red** Add “reports one 0.3.0 identity with and without Codex” with these checkpoints.

```ts
expect([pkg.version,lock.version,lock.packages[''].version,clientInfo.version,about.webVersion]).toEqual(Array(5).fill('0.3.0'))
```

- [ ] Add cases for the same contract. Update existing version assertions, CLI transport handshake and About fixtures. Verify backup restoration to matching 0.2.0 schema 7 and successful migration in disposable state. Retain disconnected CLI and distinct server status coverage.
- [ ] Run `npm test -- tests/server/release.test.ts tests/server/transport.test.ts tests/web/settings.test.tsx`. Expect the new assertion to fail on the missing behavior or new export. Exclude setup failures before proceeding.
- [ ] Update only package and root lock versions. Document old-client refresh, capabilities actually enabled, sound/browser limits, permission inheritance, staging checks, migration backup, rollback and independent SSH rollout after active work. Preserve prior outstanding manual checks.
- [ ] Run the full release gate below. Record exact outcomes and limitations. Keep asset sign-off, real-runtime proof and operational rollout distinct. Do not declare a blocked feature verified, change production or deploy.
- [ ] **Green** Repeat the exact command above. Expect all selected tests passing. Run `npm run check` with no type errors. Refactor only while green.
- [ ] Review the scoped diff and commit only the listed task files with `git commit -m "Prepare 0.3.0 metadata and operating checks" -- package.json package-lock.json tests/server/release.test.ts tests/server/transport.test.ts tests/web/settings.test.tsx README.md docs/operations.md`.

## Release gate and handoff

- [ ] From a clean implementation branch repeat target binding comparisons and confirm no production opt-in for unverified sampling or predictions. Document which checks used fixtures and which require separately authorized staging. Do not infer native support from test injection.
- [ ] Run these commands in order with Node.js 24 LTS and npm. Stop on failure, reproduce, fix test-first and repeat the gate. Use the private host environment instructions for Playwright prerequisites.

```sh
npm run check
npm test
npm run build
npm run test:e2e
```

- [ ] Require zero type errors, all selected suites passing, a successful production build and both Chromium and mobile WebKit results. Report counts, skipped checks, limitations, asset acceptance and git status. Verify no real credentials, session files or private preview artifacts entered the diff.
- [ ] Separate manual evidence from automation. With later authorization only, verify native policy and command/permission scopes, both worker modes, sequential CLI handoff, real closure semantics, physical phone and desktop playback and handoff, service recovery and proxy behavior using disposable state. Carry outstanding prior release checks forward. Keep the current service running.
- [ ] Present the implementation and evidence for review. No automatic merge, push, deployment or restart. A future approved rollout needs an independent SSH session after active work finishes and a matching pre-migration backup.
