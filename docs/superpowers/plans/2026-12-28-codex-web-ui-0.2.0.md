# Codex Web UI 0.2.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver six features while a desktop task can still be continued and answered exactly once from a phone.

**Architecture:** Keep Fastify, the existing SQLite store and a single persistent App Server child over stdio. Project native data into authenticated HTTP and the existing sequenced, server-to-browser WebSocket. Keep React mounted during Settings and isolate activated previews from both Markdown and the application.

**Tech Stack:** Node.js 24 LTS, npm, TypeScript, Fastify, node:sqlite, Zod, React, Vite, react-markdown, remark-gfm, Vitest and Playwright.

**Spec:** [Approved design with the reviewed permission amendment](../specs/2026-12-27-codex-web-ui-0.2.0-design.md) at `8ea8468`. Read it alongside this plan, [the approval contract](../specs/2026-12-27-codex-web-ui-0.1.1-design.md), AGENTS.md and [operations](../../operations.md). This is a proposal awaiting explicit implementation approval.

## Global Constraints

- Use the development checkout and private setup instructions. Preserve local changes. No production endpoints, live accounts, service restarts, deployment, CLI configuration changes, session-file access or push.
- Target Codex CLI 0.172.0 with standard initialization. Preserve native ownership, sequential handoff, sandbox, policy and the exact ordered decision contract. Only an explicit reviewer choice may change routing. Never answer, confirm, grant or replay automatically.
- Use temporary databases, synthetic frames, controlled clocks and local HTTPS. Authenticate every private route. Validate Origin and CSRF on POST, recheck session, directory identity, target and child after asynchronous work. Redact logs, URLs and errors. Keep private data out of offline caches.
- Keep optional calls independent of chat. Preserve drafts, attachments, selection, scroll, focus, pending tokens, synchronized dismissal, bounded server-memory explanations and honest uncertainty. Leave native suggestions off. No Full access, push, inline diffs, passkeys or TOTP.
- Use restrained teal, both themes, keyboard and touch, safe areas and roughly 44 CSS pixel targets. Preserve Lucide and Feather notices. Keep the existing 720px phone breakpoint.
- Use Superpowers TDD during implementation. For a fresh checkout run `npm ci` with Node 24. Build before each browser suite and run Playwright with the private environment in a subshell. Never run these instructions as part of plan review.

## Review Focus

1. A phone submits an old reviewer revision after another client turns automatic review on and back off. The draft must survive and no turn may start (Tasks 3–4).
2. A title changes while the last page of a search is in flight. A stale hit must not return (Task 2).
3. An old usage request resolves after an identity change or a new meter event. It cannot restore private data or regress that meter (Task 6).
4. A hidden completed result is geometrically visible beneath Settings or an expanded preview. It must remain unread (Tasks 9 and 13).
5. A file or parent directory changes between checking the marker and reading bytes. Never return substituted content or hang on a special file (Task 11).

---

## Execution map

Work in numbered order. Each task produces a reviewable commit. Tasks 1–2 own names, 3–4 reviewer selection, 5–7 usage, 8–9 Settings, 10 Markdown, 11–14 previews and 15–16 release evidence. Keep one integration plan because the features share strict snapshot schemas, the composer and the same two-device tests. Separate commits let each feature be reviewed independently.

The file lists below are repository-relative. New feature modules own their schemas and logic. Extend existing `src/shared/events.ts` for sequenced changes and snapshot fields, `src/server/routes.ts` for protected endpoints, `src/server/live.ts` for snapshot assembly and `src/web/workspace.ts` for reconciliation. Split out local helpers in the listed tests for synthetic fixtures. Code excerpts are test assertions to add inside named cases, using the setups described in each task. For each task stage only its listed files, inspect `git diff --cached --check` and the staged diff, and commit only intended hunks. Never stage unrelated edits.

### Task 1 — Native names and verified snapshots

**Files**

- Create `src/shared/names.ts`, `src/server/codex/names.ts`
- Modify `src/server/codex/history.ts`, `src/server/routes.ts`, `src/server/live.ts`, `src/shared/events.ts`
- Test `tests/server/history.test.ts`, `tests/server/live.test.ts`

**Interfaces**

- createNames(app: FastifyInstance) → { read(target: Target): `Promise<NameState>`, save(input: RenameInput): `Promise<RenameResult>` }
- NameState = Target & { nativeName: string | null, title: string }. RenameInput = Target & { expectedName: string | null, name: string }. RenameResult = { status: 'saved' | 'conflict' | 'uncertain', current?: NameState }. Snapshot.selectedName? and Change { type: 'name', value: NameState }.

- [ ] **1. Write the failing case.** Race two null-name saves for the same off-page thread with different desired names. Hold the first native call until both HTTP requests have arrived, then release it.

~~~ts
expect(results.map(r => r.status)).toEqual(['saved', 'conflict'])
expect(writes).toEqual([{threadId:'t', name:'Backup retention'}])
~~~

- [ ] **2. Pin adjacent cases.** Add cases for equal names, blank input, archived or foreign IDs, changed inode, late notification with no name, active turn, stale generation and lost response. Assert unchanged IDs, no turn, no unsubscribe and no second write.
- [ ] **3. Verify red.** Run `npm test -- tests/server/history.test.ts tests/server/live.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** In history.ts expose the existing checked metadata and fallback preview as readName(target: Target): `Promise<NameState>`. Preserve null separately from unknown. Add POST /api/threads/rename with strict body, per-ID FIFO and bounded busy rejection. Recheck under the queue, skip identical names, compare before thread/name/set, re-read after reply or uncertainty. Keep a pending native write fenced until settled or runtime exit.
- [ ] **5. Integrate and exercise the boundary.** Handle thread/name/updated from the current child outside the active-turn filter. Resolve idle membership through registered paths and history.check. Coalesce invalidations and re-read. Reject stale reads by generation and per-thread sequence. Hydrate verified selectedName even off page and apply buffered changes to selection and matching rows. Missing metadata must not break active history.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/shared/names.ts src/server/codex/names.ts src/server/codex/history.ts src/server/routes.ts src/server/live.ts src/shared/events.ts tests/server/history.test.ts tests/server/live.test.ts
git diff --cached --check
git commit -m "Verify and synchronize native conversation names" -- src/shared/names.ts src/server/codex/names.ts src/server/codex/history.ts src/server/routes.ts src/server/live.ts src/shared/events.ts tests/server/history.test.ts tests/server/live.test.ts
~~~

### Task 2 — Conflict dialog and search reconciliation

**Files**

- Create `src/web/RenameConversation.tsx`
- Modify `src/web/App.tsx`, `src/web/Navigation.tsx`, `src/web/workspace.ts`, `src/web/theme.css`
- Test `tests/web/navigation.test.tsx`

**Interfaces**

- RenameConversation({ value, ready, close, refresh }: RenameProps): ReactElement consuming Task 1 NameState and RenameResult
- Workspace.nameEpoch: number, advanced on name changes and snapshot replacement. Pass it to SearchDialog and capture it in loadThreads.

- [ ] **1. Write the failing case.** Open a delayed second search page, rename its final matching row remotely and resolve the stale page after the refreshed first page.

~~~ts
expect(screen.queryByRole('button',{name:/Old title/})).toBeNull()
expect(screen.getByRole('heading',{name:'Fresh title'})).toBeVisible()
~~~

- [ ] **2. Pin adjacent cases.** Test unsent and failed-first-send drafts, two conflicts, IME Enter, Escape, Keep current, Save my title, unchanged native name with new fallback, reconnect and uncertain save with preserved edit.
- [ ] **3. Verify red.** Run `npm test -- tests/web/navigation.test.tsx`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Replace only the header action. Use selectedName before picked titles. Prefill the whole title. Disable blank, duplicate and offline saves. Refresh expectedName only after showing the new conflicting value. Suppress implicit Enter in conflict. Return focus to the pencil. Preserve per-project New chat controls.
- [ ] **5. Integrate and exercise the boundary.** Invalidate outstanding search and paging on epoch changes, reset affected cursors, rerun the same query and discard old results. Reconcile off-page selected titles without unmounting the transcript. Clear stale state on target removal.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/web/RenameConversation.tsx src/web/App.tsx src/web/Navigation.tsx src/web/workspace.ts src/web/theme.css tests/web/navigation.test.tsx
git diff --cached --check
git commit -m "Keep renamed conversations current across devices and searches" -- src/web/RenameConversation.tsx src/web/App.tsx src/web/Navigation.tsx src/web/workspace.ts src/web/theme.css tests/web/navigation.test.tsx
~~~

### Task 3 — Durable reviewer choice and normal turn dispatch

**Files**

- Create `src/shared/reviewer.ts`, `src/server/reviewers.ts`, `src/server/codex/reviewer.ts`, `tests/server/reviewer.test.ts`
- Modify `src/server/store.ts`, `src/server/projects.ts`, `src/server/codex/history.ts`, `src/server/codex/turns.ts`, `src/server/routes.ts`, `src/server/live.ts`, `src/shared/api.ts`, `src/shared/events.ts`
- Test `tests/server/reviewer.test.ts`, `tests/server/turns.test.ts`, `tests/server/projects.test.ts`, `tests/server/requests.test.ts`

**Interfaces**

- createReviewers(db: DatabaseSync) → { get(target: Target): Preference, set(target: Target, expected: number, choice: Reviewer | null): Preference }. Reviewer = 'user' | 'auto_review'.
- Preference = { choice: Reviewer | null, revision: number }. ReviewerState = Preference & { observed: Reviewer | null, availability: 'unknown' | 'supported' | 'restricted' | 'unsupported' }. Snapshot.reviewer? and Change { type: 'reviewer', target: Target, value: ReviewerState }. Send gains draftReviewer?: Reviewer and reviewerRevision?: number.

- [ ] **1. Write the failing case.** On an existing target save auto_review at 0 then user at 1. Submit revision 0 through the current turns fixture and inspect calls.

~~~ts
expect((await post({...send('t'),reviewerRevision:0})).statusCode).toBe(409)
expect(count('turn/start')).toBe(0)
~~~

- [ ] **2. Pin adjacent cases.** Cover upgrade from schema 6, fresh install, restart, recovery reset to null with advanced revision, no model choice, unchanged versus replaced directory, removal cascade, forbidden inputs, lost replies, concurrent changes, multipart and rejected empty-thread recovery. Assert inherited starts omit the field and explicit starts send only the chosen approvalsReviewer. Steer, Stop and manual callbacks stay unchanged.
- [ ] **3. Verify red.** Run `npm test -- tests/server/reviewer.test.ts tests/server/turns.test.ts tests/server/projects.test.ts tests/server/requests.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Append migration 7 for reviewer_choices(projectId, threadId, choice, revision) with composite key, checked nullable enum, positive revision and cascading project FK. Invalidate choices transactionally on changed identity. POST /api/reviewer accepts Target, expected revision and nullable choice. Check membership and compare-and-set synchronously after async validation. Publish immediately. No row means null at 0. Retain revision on reset. Never persist observed settings.
- [ ] **5. Integrate and exercise the boundary.** Serialize preference commit and normal dispatch with a short per-thread check. Reject stale or missing revisions for saved threads before resume and recheck before dispatch. Reserve first-send choice only after verified ID creation. Reject draftReviewer on existing targets and reviewer fields on steering. Include choices in existing operation fingerprints. Keep retryEmpty bound to the same ID. Capture start/resume reviewer before metadata stripping and verified thread/settings/updated events. Invalidate observations on release or child change. Apply saved choice only on normal turn/start. Preserve the native approval object and all early-start guards. No silent policy fallback on rejection. For release or unsupported project handling, distinguish explicitly rejected settings from unknown observations. Never retry a rejected auto_review send under user, or the reverse. Keep rejection recovery available if a preference is already saved. Record a known rejection separately from uncertain delivery. Do not equate any generic invalid-parameters error with a proven policy restriction.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/shared/reviewer.ts src/server/reviewers.ts src/server/codex/reviewer.ts tests/server/reviewer.test.ts src/server/store.ts src/server/projects.ts src/server/codex/history.ts src/server/codex/turns.ts src/server/routes.ts src/server/live.ts src/shared/api.ts src/shared/events.ts tests/server/turns.test.ts tests/server/projects.test.ts tests/server/requests.test.ts
git diff --cached --check
git commit -m "Persist explicit reviewer choices and fence stale sends" -- src/shared/reviewer.ts src/server/reviewers.ts src/server/codex/reviewer.ts tests/server/reviewer.test.ts src/server/store.ts src/server/projects.ts src/server/codex/history.ts src/server/codex/turns.ts src/server/routes.ts src/server/live.ts src/shared/api.ts src/shared/events.ts tests/server/turns.test.ts tests/server/projects.test.ts tests/server/requests.test.ts
~~~

### Task 4 — Composer checkbox and recovery

**Files**

- Create `src/web/ReviewerControl.tsx`
- Modify `src/web/Composer.tsx`, `src/web/drafts.ts`, `src/web/theme.css`, `src/web/workspace.ts`, `src/server/codex/turns.ts`, `src/shared/api.ts`, `src/web/ModelPicker.tsx`, `tests/server/models.test.ts`
- Test `tests/web/composer.test.tsx`, `tests/web/navigation.test.tsx`, `tests/web/models.test.tsx`

**Interfaces**

- ReviewerControl({ state, ready, active, onChange }: ReviewerProps): ReactElement with onChange(choice: Reviewer | null): `Promise<void>` using Task 3
- Draft.draftReviewer?: Reviewer and ModelOptions.defaultReviewer?: Reviewer | null for draft display only. Expose that default through src/web/ModelPicker.tsx without triggering a second config read.

- [ ] **1. Write the failing case.** Render an unknown inherited draft, toggle once and change projects. Inspect the first send and the untouched second draft.

~~~ts
expect(firstSend.draftReviewer).toBe('auto_review')
expect(secondSend).not.toHaveProperty('draftReviewer')
~~~

- [ ] **2. Pin adjacent cases.** Test known manual and automatic defaults, an explicit uncheck against automatic, restricted state, stale revision, same-thread update from phone, unsaved images, lost acknowledgement, restart, known rejection and uncertain delivery. Assert no confirmation and no answer POST.
- [ ] **3. Verify red.** Run `npm test -- tests/web/composer.test.tsx tests/web/navigation.test.tsx tests/web/models.test.tsx`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** In ModelPicker.tsx report only the parsed top-level config default via onDefaultReviewer(value: Reviewer | null). Show indeterminate Using Codex default for unknown. A single click from indeterminate selects automatic. Label next-turn intent separately from observed state. Disable unavailable changes. Keep local draft choice out of storage. Pass reviewerRevision on existing normal sends including retryEmpty and omit it on Steer.
- [ ] **5. Integrate and exercise the boundary.** Save existing preferences immediately. Disable competing normal sends during save, preserve Stop, Steer and answers. On conflict or lost response refresh once, retain text and files, require a deliberate next action. Offer reset to inheritance on rejection without resending the turn. Keep unsupported modes and application errors distinct.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/web/ReviewerControl.tsx src/web/Composer.tsx src/web/drafts.ts src/web/theme.css src/web/workspace.ts src/server/codex/turns.ts src/shared/api.ts src/web/ModelPicker.tsx tests/server/models.test.ts tests/web/composer.test.tsx tests/web/navigation.test.tsx tests/web/models.test.tsx
git diff --cached --check
git commit -m "Add the synchronized Approve for me checkbox" -- src/web/ReviewerControl.tsx src/web/Composer.tsx src/web/drafts.ts src/web/theme.css src/web/workspace.ts src/server/codex/turns.ts src/shared/api.ts src/web/ModelPicker.tsx tests/server/models.test.ts tests/web/composer.test.tsx tests/web/navigation.test.tsx tests/web/models.test.tsx
~~~

### Task 5 — Usage normalization and freshness

**Files**

- Create `src/shared/usage.ts`, `src/server/codex/usage.ts`, `tests/server/usage.test.ts`
- Test `tests/server/usage.test.ts`

**Interfaces**

- normalizeUsage(raw: unknown, now: number): Usage and mergeMeter(previous: Usage, raw: unknown, now: number): Usage
- Usage = { meters: Meter[], mainId: string | null, partial: boolean, readAt: number | null, plan?: string, credits?: Credits }. Meter carries id, optional label, primary and secondary windows and observedAt in milliseconds. Window data carries remaining, durationMins and resetAtMs, each nullable. severity(left: number): 'normal' | 'warning' | 'critical'.

- [ ] **1. Write the failing case.** Use an overlapping compatibility view, a distinct meter and a sparse primary update. Exercise thresholds before rounding.

~~~ts
expect(usage.meters).toHaveLength(2)
expect([25.1,25,10.1,10,0].map(severity)).toEqual(['normal','warning','warning','critical','critical'])
~~~

- [ ] **2. Pin adjacent cases.** Test missing and empty maps, invalid subsets, duplicate display names, ambiguous main meter, unknown ID, missing fields, explicit null spend controls, unlimited credits, nonfinite percentages, timestamp overflow and seconds conversion.
- [ ] **3. Verify red.** Run `npm test -- tests/server/usage.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Prefer usable map entries, otherwise the single snapshot. Match compatibility ID then codex. Keep nullable labels and actual durations. Compute clamped 100 minus finite usedPercent, never infer permission from percentages. Strictly project display fields, strip IDs tied to accounts, banners and raw errors. Bound to 64 meters and 256 characters per label, flag truncation.
- [ ] **5. Integrate and exercise the boundary.** Merge only identified meters. Preserve omitted descriptive metadata and unrelated clocks. Mark incomplete data, distinguish null from omitted and retire absent meters only after a complete authoritative read. Order the main meter first. Keep identity comparison outside the browser contract.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/shared/usage.ts src/server/codex/usage.ts tests/server/usage.test.ts
git diff --cached --check
git commit -m "Normalize native quota snapshots without double counting" -- src/shared/usage.ts src/server/codex/usage.ts tests/server/usage.test.ts
~~~

### Task 6 — Shared usage reads, changes and invalidation

**Files**

- Create `src/server/usage-cache.ts`, `tests/server/usage-cache.test.ts`
- Modify `src/server/codex/usage.ts`, `src/server/routes.ts`, `src/server/live.ts`, `src/shared/events.ts`, `src/shared/usage.ts`
- Test `tests/server/usage-cache.test.ts`, `tests/server/live.test.ts`, `tests/server/transport.test.ts`

**Interfaces**

- createUsageCache(app: FastifyInstance, now: () => number) → { read(reason: UsageReason): `Promise<UsageView>`, current(): UsageView, invalidate(): void }. Use Task 5.
- UsageReason = 'connect' | 'foreground' | 'settings' | 'periodic' | 'reset' | 'manual'. UsageView carries epoch, sequence, usage or null, status (loading, ready, unavailable, failed), retryAt and server time. Snapshot.usage? and Change { type: 'usage', value: UsageView }.

- [ ] **1. Write the failing case.** Hold a read from identity A, invalidate, complete B, release A and check both the snapshot and last emitted event.

~~~ts
expect(cache.current().usage?.plan).toBe('B')
expect(broadcasts.at(-1)?.value.epoch).toBe(cache.current().epoch)
~~~

- [ ] **2. Pin adjacent cases.** Use fake time for parallel devices, 60s and 300s boundaries, 600s stale, 1800s expiry, repeated expired reset, per-meter event during read, delayed replies after timeout, account/updated, child exit and malformed replies. Verify snapshots and answers finish while a read hangs.
- [ ] **3. Verify red.** Run `npm test -- tests/server/usage-cache.test.ts tests/server/live.test.ts tests/server/transport.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** POST /api/usage accepts only reason. Single-flight per identity and child, with an independent 10s UI deadline, 15/30/60/120/300s failure delays and a 5s manual cooldown. Share fresh reads across clients. Issue account/rateLimits/read with excludeResetCreditDetails true. Avoid capabilities with side effects. Keep one unresolved call accounted for after timeout. Limit concurrent unresolved optional calls across epochs and stop issuing them if the budget of four per child is exhausted. Never restart the child.
- [ ] **5. Integrate and exercise the boundary.** Track epoch plus per-meter update ordering. On change clear prior values and in-flight ownership, ignore obsolete callbacks, and never cache account identifiers in live buffers. Resolve old pending callers against current state. Coalesce resets by meter, slot and timestamp. Emit sanitized state on the existing stream. Expose cached state synchronously in snapshots and expire without polling. Keep optional state bounded under the socket budget. Reject reset requests as cache hits unless the server sees an overdue unhandled timestamp. Throttle ambiguous event recovery. Use an epoch cutover for runtime, account notification and changed private account ID. Never rehydrate a previous epoch from replay.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/server/usage-cache.ts tests/server/usage-cache.test.ts src/server/codex/usage.ts src/server/routes.ts src/server/live.ts src/shared/events.ts src/shared/usage.ts tests/server/live.test.ts tests/server/transport.test.ts
git diff --cached --check
git commit -m "Share bounded usage reads and invalidate stale account data" -- src/server/usage-cache.ts tests/server/usage-cache.test.ts src/server/codex/usage.ts src/server/routes.ts src/server/live.ts src/shared/events.ts src/shared/usage.ts tests/server/live.test.ts tests/server/transport.test.ts
~~~

### Task 7 — Usage widget and foreground scheduling

**Files**

- Create `src/web/Usage.tsx`, `src/web/useUsage.ts`, `tests/web/usage.test.tsx`
- Modify `src/web/App.tsx`, `src/web/Navigation.tsx`, `src/web/workspace.ts`, `src/web/theme.css`
- Test `tests/web/usage.test.tsx`, `tests/web/navigation.test.tsx`

**Interfaces**

- useUsage(workspace: Workspace): UsageController with view: UsageView and refresh(reason: UsageReason): `Promise<void>`, consuming Task 6
- UsageWidget({ controller, mobile, openSubscription }: UsageWidgetProps) and UsageDetails({ controller }: { controller: UsageController }) returning ReactElement. openSubscription is optional until Task 9.

- [ ] **1. Write the failing case.** Render two visible devices, collapse one, then hide both and advance the clock. Fire two ticks after the same expiry.

~~~ts
expect(resetRequests).toHaveLength(1)
expect(hiddenPeriodicRequests).toHaveLength(0)
~~~

- [ ] **2. Pin adjacent cases.** Test 60s freshness, five-minute periodic refresh, stale after ten minutes, muted last success, unavailable, partial fields, DST/local dates, missing duration, unconfirmed reset and additional critical meter while collapsed. Assert a countdown never refills a bar.
- [ ] **3. Verify red.** Run `npm test -- tests/web/usage.test.tsx tests/web/navigation.test.tsx`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Mount one controller in WorkspaceView per authenticated client. Trigger connect/reconnect/foreground, visible timer, manual, section entry and visible reset reads. Use sequence and epoch to discard obsolete HTTP completions. Clear timers on hidden, offline or logout. Refresh overdue boundaries on return. No per-second server calls.
- [ ] **5. Integrate and exercise the boundary.** Render above connection status. Default expanded on desktop and collapsed on mobile. Store local layout preferences separately. Label actual durations and slots, use accessible remaining-value bars, local times, countdowns and worst severity text. Bound expanded details on short screens and preserve sign-out. Use the same details component for Settings.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/web/Usage.tsx src/web/useUsage.ts tests/web/usage.test.tsx src/web/App.tsx src/web/Navigation.tsx src/web/workspace.ts src/web/theme.css tests/web/navigation.test.tsx
git diff --cached --check
git commit -m "Show responsive subscription usage and honest refresh states" -- src/web/Usage.tsx src/web/useUsage.ts tests/web/usage.test.tsx src/web/App.tsx src/web/Navigation.tsx src/web/workspace.ts src/web/theme.css tests/web/navigation.test.tsx
~~~

### Task 8 — Installed plugin inventory and About metadata

**Files**

- Create `src/server/codex/plugins.ts`, `src/shared/installation.ts`, `src/server/version.ts`, `tests/server/installation.test.ts`
- Modify `src/server/codex/protocol.ts`, `src/server/codex/transport.ts`, `src/server/routes.ts`
- Test `tests/server/installation.test.ts`, `tests/server/boot.test.ts`, `tests/server/transport.test.ts`

**Interfaces**

- readInstalled(rpc: Rpc): `Promise<Inventory>`, parseCliVersion(agent: string): string | null, webVersion: string
- Inventory = { status: 'complete' | 'incomplete' | 'unavailable' | 'failed', rows: PluginRow[] }. PluginRow = { name: string, localVersion: string | null, enabled: boolean | null }. About = { webVersion: string, cliVersion: string | null }.

- [ ] **1. Write the failing case.** Use one installed plugin with only remote version, one suggested row and one marketplace error.

~~~ts
expect(inventory).toEqual({status:'incomplete',rows:[{name:'Tool',localVersion:null,enabled:false}]})
~~~

- [ ] **2. Pin adjacent cases.** Test omitted load errors, zero complete results, all sources failed, duplicate identities, same name across markets, missing state, unsupported method, hang, failure, replacement child and user agents containing unrelated version strings. Assert no raw paths or marketplace metadata.
- [ ] **3. Verify red.** Run `npm test -- tests/server/installation.test.ts tests/server/boot.test.ts tests/server/transport.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** POST /api/plugins/installed issues only plugin/installed with empty parameters and no suggestions. Deduplicate by marketplace and plugin identity, filter installed, preserve unknowns, cap at 500 display rows and mark truncation. Share pending calls and use the same timeout discipline as Task 6. Drop invalidated returns. No fallback process or catalog endpoint.
- [ ] **5. Integrate and exercise the boundary.** Read root package.json once in version.ts via a module-relative path valid in src/server and dist/server. Feed clientInfo.version and GET /api/about. Extract only a tested, unambiguous Codex CLI version from initialization. Clear with child exit. Leave absent or unexpected formats unknown. Never echo userAgent.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/server/codex/plugins.ts src/shared/installation.ts src/server/version.ts tests/server/installation.test.ts src/server/codex/protocol.ts src/server/codex/transport.ts src/server/routes.ts tests/server/boot.test.ts tests/server/transport.test.ts
git diff --cached --check
git commit -m "Expose optional installed inventory and verified build information" -- src/server/codex/plugins.ts src/shared/installation.ts src/server/version.ts tests/server/installation.test.ts src/server/codex/protocol.ts src/server/codex/transport.ts src/server/routes.ts tests/server/boot.test.ts tests/server/transport.test.ts
~~~

### Task 9 — Dedicated Settings and attention

**Files**

- Create `src/web/Settings.tsx`, `tests/web/settings.test.tsx`
- Modify `src/web/App.tsx`, `src/web/Navigation.tsx`, `src/web/Conversation.tsx`, `src/web/RequestForm.tsx`, `src/web/CommandApproval.tsx`, `src/web/theme.css`
- Test `tests/web/settings.test.tsx`, `tests/web/navigation.test.tsx`, `tests/web/conversation.test.tsx`, `tests/web/composer.test.tsx`

**Interfaces**

- Settings({ section, select, back, workspace, usage, review, theme, appearance }: SettingsProps): ReactElement consuming Tasks 7–8. Section = 'appearance' | 'subscription' | 'plugins' | 'about'.
- WorkspaceView owns Settings state, review(target: Target, requestToken: string): void and covered: boolean. Reuse Conversation.covered for acknowledgements.

- [ ] **1. Write the failing case.** While Settings covers a visible transcript, finish a turn, emit an intersecting observer entry, then return to the result.

~~~ts
expect(readPostsWhileCovered).toHaveLength(0)
expect(readPostsAfterViewing).toHaveLength(1)
~~~

- [ ] **2. Pin adjacent cases.** Test multiple simultaneous pending requests, remote resolution while choosing, stale controls, policy confirmation clearing, warning detail navigation, focus restoration after drawer closure, browser Back, draft and image preservation, disconnected and revoked clients, independent About states and all plugin outcomes.
- [ ] **3. Verify red.** Run `npm test -- tests/web/settings.test.tsx tests/web/navigation.test.tsx tests/web/conversation.test.tsx tests/web/composer.test.tsx`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Place Settings alongside an inert mounted workspace. Replace footer Appearance with a gear. Use desktop two-column navigation, phone list and detail, local history state without private URLs, Escape, Back and focus restoration. Default desktop Appearance, support widget deep link and refresh Subscription. Reuse theme controls. Fetch inventory and About only on entry with safe retries.
- [ ] **5. Integrate and exercise the boundary.** Show Review and a chooser for multiple tokens, revalidate before revealing a request and avoid automatic focus jumps on arrival. Clear local confirmations when covered without unmounting drafts. Preserve warning dismissal and actual visibility checks. When leaving Settings handle removed projects safely. Keep Settings errors local.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/web/Settings.tsx tests/web/settings.test.tsx src/web/App.tsx src/web/Navigation.tsx src/web/Conversation.tsx src/web/RequestForm.tsx src/web/CommandApproval.tsx src/web/theme.css tests/web/navigation.test.tsx tests/web/conversation.test.tsx tests/web/composer.test.tsx
git diff --cached --check
git commit -m "Keep work and pending requests live behind responsive Settings" -- src/web/Settings.tsx tests/web/settings.test.tsx src/web/App.tsx src/web/Navigation.tsx src/web/Conversation.tsx src/web/RequestForm.tsx src/web/CommandApproval.tsx src/web/theme.css tests/web/navigation.test.tsx tests/web/conversation.test.tsx tests/web/composer.test.tsx
~~~

### Task 10 — Streaming GFM and original Markdown copy

**Files**

- Create `src/web/AssistantMarkdown.tsx`, `tests/web/markdown.test.tsx`
- Modify `package.json`, `package-lock.json`, `src/web/Conversation.tsx`, `src/web/theme.css`
- Test `tests/web/markdown.test.tsx`, `tests/web/conversation.test.tsx`

**Interfaces**

- AssistantMarkdown({ text }: { text: string }): ReactElement and tableSource(text: string, start: number, end: number): string
- Assistant-only render path with stable component identities and source offsets. Task 13 adds optional preview context.

- [ ] **1. Write the failing case.** Render a split header, then aligned delimiter, incomplete row with escaped pipe, final row and surrounding prose. Copy the completed table.

~~~ts
expect(copied).toBe(markdownTable)
expect(screen.getByRole('columnheader',{name:'Duration'})).toBeVisible()
~~~

- [ ] **2. Pin adjacent cases.** Test malicious raw HTML, encoded and malformed protocols, remote image and autolink traps, strikethrough, disabled checkboxes, copy failure, long unbroken cells, multiple tables, emoji before offsets, CRLF and identical-looking fenced code. Assert user and tool content stays plain.
- [ ] **3. Verify red.** Run `npm test -- tests/web/markdown.test.tsx tests/web/conversation.test.tsx`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Install remark-gfm with npm after the failing behavioral test. Move only agent Markdown to the new renderer. Keep skipHtml, image suppression, validated absolute HTTP(S) links and safe window attributes. Reuse CopyButton for code and table source slices. Preserve original offsets across Markdown extensions.
- [ ] **5. Integrate and exercise the boundary.** Use semantic alignment and adaptive wrapped cells with focusable horizontal scrolling, overflow cue and copy control outside. Maintain scroll positions through delta updates. Render incomplete text using the same parser as history.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/web/AssistantMarkdown.tsx tests/web/markdown.test.tsx package.json package-lock.json src/web/Conversation.tsx src/web/theme.css tests/web/conversation.test.tsx
git diff --cached --check
git commit -m "Render accessible streaming GFM tables and copy exact source" -- src/web/AssistantMarkdown.tsx tests/web/markdown.test.tsx package.json package-lock.json src/web/Conversation.tsx src/web/theme.css tests/web/conversation.test.tsx
~~~

### Task 11 — Preview markers and safe project-local reads

**Files**

- Create `src/shared/preview.ts`, `src/server/preview-file.ts`, `tests/server/preview-file.test.ts`
- Modify `package.json`, `package-lock.json`, `src/server/projects.ts`
- Test `tests/server/preview-file.test.ts`

**Interfaces**

- parsePreviews(text: string): PreviewBlock[] returning original source ranges, occurrence and marker or legacy fallback. PreviewMarker = { v: 1, title: string, file: string, sha256: string }.
- readPreview(root: Registration, threadId: string, marker: PreviewMarker): `Promise<string>` returning verified UTF-8. Export Registration from src/server/projects.ts.

- [ ] **1. Write the failing case.** Swap a parent symlink during lookup and replace a candidate with a FIFO. Test hard links, invalid UTF-8, traversal, changed digest and same bytes with a different name.

~~~ts
await expect(readPreview(project,'t',changed)).rejects.toMatchObject({code:'changed'})
expect(Buffer.byteLength(exactLimit)).toBe(5242880)
~~~

- [ ] **2. Pin adjacent cases.** Test 5 MiB and one byte over, duplicate or extra JSON keys, malformed versions, actual legacy delimiters versus literal escape text, partial stream, code blocks, links and quotes. Legacy input must perform zero file operations.
- [ ] **3. Verify red.** Run `npm test -- tests/server/preview-file.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Declare direct Markdown AST dependencies unified, remark-parse and the existing GFM plugin using npm. Parse only standalone root paragraphs from their original ranges. Enforce the spec marker syntax and byte limits, title 1–120, safe ASCII stem, .html up to 128 characters and 64 lowercase hex. Reject duplicate keys before parsing, including escaped equivalents. Recognize actual U+E200/U+E202/U+E201 legacy syntax only. Match a fixed ordered ASCII-key grammar with JSON string values, no extra tokens. Use the same ordered serializer in Task 14.
- [ ] **5. Integrate and exercise the boundary.** On Linux pin the registered root and each literal component with directory descriptors and O_DIRECTORY plus O_NOFOLLOW. Validate root dev/inode. Open single safe child components via pinned /proc/self/fd descriptors with no-follow and final nonblocking open. Reject missing proc support, special files, links and invalid IDs. Read at most 5 MiB plus one, verify SHA-256 on that buffer and decode strictly. Close every handle, recheck registration and fail closed on races. Never reopen the checked pathname for delivery.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/shared/preview.ts src/server/preview-file.ts tests/server/preview-file.test.ts package.json package-lock.json src/server/projects.ts
git diff --cached --check
git commit -m "Validate versioned markers and pin preview file reads" -- src/shared/preview.ts src/server/preview-file.ts tests/server/preview-file.test.ts package.json package-lock.json src/server/projects.ts
~~~

### Task 12 — Authorized artifact retrieval

**Files**

- Create `src/server/previews.ts`, `tests/server/previews.test.ts`
- Modify `src/server/codex/history.ts`, `src/server/routes.ts`, `src/server/live.ts`, `src/shared/preview.ts`
- Test `tests/server/previews.test.ts`, `tests/server/auth.test.ts`, `tests/server/history.test.ts`

**Interfaces**

- PreviewRequest = Target & { turnId: string, itemId: string, occurrence: number }. history.finalMessage(target: Target, turnId: string, itemId: string): `Promise<string>`.
- POST /api/previews/open via openPreview(input: PreviewRequest): `Promise<{html: string}>`. Fixed errors for unavailable, changed, oversized and invalid. Use Task 11.

- [ ] **1. Write the failing case.** Try a real marker in a foreign thread, an unfinished item, a user message and a forged browser path. Observe file-reader calls.

~~~ts
expect(unauthorizedReads).toHaveLength(0)
expect(response.headers['cache-control']).toBe('no-store')
~~~

- [ ] **2. Pin adjacent cases.** Test wrong Origin, missing CSRF, expired session mid-read, missing occurrence, history paging, removed project, stale generation and a valid second revision. Assert response is inert JSON, has nosniff, and contains only verified content.
- [ ] **3. Verify red.** Run `npm test -- tests/server/previews.test.ts tests/server/auth.test.ts tests/server/history.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Resolve the exact assistant item from native history under history.check without claiming the writer. Use bounded thread/items/list pages scoped to the turn with existing turn fallback for incomplete native support. Require verified finality, conservatively wait for terminal history if needed. Limit lookup to 20 pages, reject repeated cursors, and return unavailable on incomplete proof.
- [ ] **5. Integrate and exercise the boundary.** Parse and select the authoritative occurrence, read with Task 11, recheck session, membership and generation, and return the same verified bytes as JSON text. Never accept browser-supplied path, digest or HTML. No file mount, reference URL, live payload or offline persistence. Keep errors fixed and private.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/server/previews.ts tests/server/previews.test.ts src/server/codex/history.ts src/server/routes.ts src/server/live.ts src/shared/preview.ts tests/server/auth.test.ts tests/server/history.test.ts
git diff --cached --check
git commit -m "Bind preview access to the verified assistant item" -- src/server/previews.ts tests/server/previews.test.ts src/server/codex/history.ts src/server/routes.ts src/server/live.ts src/shared/preview.ts tests/server/auth.test.ts tests/server/history.test.ts
~~~

### Task 13 — Explicit preview activation and browser containment

**Files**

- Create `src/server/preview-shell.ts`, `src/web/Preview.tsx`, `tests/web/preview.test.tsx`, `tests/e2e/preview.spec.ts`
- Modify `src/server/app.ts`, `src/server/auth.ts`, `src/web/App.tsx`, `src/web/AssistantMarkdown.tsx`, `src/web/Conversation.tsx`, `src/web/theme.css`, `tests/fixtures/fake-codex.mjs`
- Test `tests/web/preview.test.tsx`, `tests/e2e/preview.spec.ts`, `tests/e2e/pwa.spec.ts`, `tests/server/auth.test.ts`

**Interfaces**

- PreviewCard({ request, title, controller }: PreviewCardProps): ReactElement. usePreview(): PreviewController exposes open(request: PreviewRequest, expanded: boolean): `Promise<void>`, close(): void and expanded: boolean.
- Task 10 gains optional context with target, turnId, itemId and finality. Use Tasks 11–12 and Task 9 covered state. GET /preview-shell serves a fixed content-free document only.

- [ ] **1. Write the failing case.** Load two synthetic revisions, keep the first card closed through reload, explicitly open it, expand and restore, then activate the other.

~~~ts
// Playwright
expect(openRequestsBeforeClick).toBe(0)
await expect(page.locator('iframe')).toHaveCount(1)
~~~

- [ ] **2. Pin adjacent cases.** Test spoofed messages, changed items, hidden unread completion, expired identity, late opens, logout, offline reload, closed frames and a synthetic local collector for fetch, image, form, child-frame, popup and top-navigation attempts. Assert no app callback, cookie, storage or DOM access. Record self-navigation separately without expecting total network isolation.
- [ ] **3. Verify red.** Run `npm test -- tests/web/preview.test.tsx tests/server/auth.test.ts && npm run build && npm run test:e2e -- tests/e2e/preview.spec.ts tests/e2e/pwa.spec.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Give only the fixed frame route its own CSP with sandbox allow-scripts, frame-ancestors self, default-src none, inline script/style, data images, base-uri none, form-action none and no connections, workers or nested frames. No-referrer, no-store, nosniff and restrictive Permissions-Policy. Keep the parent policy unchanged. Bind a one-use bootstrap-created MessageChannel to the exact sandboxed iframe and activation generation. Remove listeners and close transfer ports before rendering verified bytes in that opaque document. Prove policy survives document replacement in both engines. If the check fails block execution and revise the design before shipping. Use a fresh browsing context per activation, validate bootstrap sender window and parent origin in the loader, and accept no message from an unexpected document. Grant no navigation, downloads, popup, form or same-origin sandbox tokens.
- [ ] **5. Integrate and exercise the boundary.** Render cards by original Markdown ranges without breaking table offsets. Keep generated content outside React DOM. Show trust warning, unavailable legacy text, Open preview, Expand and Close. Keep one iframe mounted through size changes, expose external controls and restore focus. Close and abort on replacement, selection change, Settings, disconnection or revocation. Never accept app commands from frame messages. Check application CSP, activation and both browser engines before enabling this path.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- src/server/preview-shell.ts src/web/Preview.tsx tests/web/preview.test.tsx tests/e2e/preview.spec.ts src/server/app.ts src/server/auth.ts src/web/App.tsx src/web/AssistantMarkdown.tsx src/web/Conversation.tsx src/web/theme.css tests/fixtures/fake-codex.mjs tests/e2e/pwa.spec.ts tests/server/auth.test.ts
git diff --cached --check
git commit -m "Isolate explicitly activated previews from the application" -- src/server/preview-shell.ts src/web/Preview.tsx tests/web/preview.test.tsx tests/e2e/preview.spec.ts src/server/app.ts src/server/auth.ts src/web/App.tsx src/web/AssistantMarkdown.tsx src/web/Conversation.tsx src/web/theme.css tests/fixtures/fake-codex.mjs tests/e2e/pwa.spec.ts tests/server/auth.test.ts
~~~

### Task 14 — Optional visualization skill and revision history

**Files**

- Create `skills/codex-web-ui-visualizations/SKILL.md`, `skills/codex-web-ui-visualizations/scripts/save-preview.mjs`, `tests/server/preview-skill.test.ts`
- Modify `README.md`, `docs/operations.md`
- Test `tests/server/preview-skill.test.ts`, `tests/server/preview-file.test.ts`

**Interfaces**

- Standalone Node 24 helper invoked in the verified thread working directory with a plain title argument and UTF-8 HTML on stdin. Derive ID from CODEX_THREAD_ID only.
- Print one Task 11 marker to stdout, diagnostics without secrets to stderr. No app, plugin installation or CLI session access required.

- [ ] **1. Write the failing case.** Generate two revisions under a synthetic ID in a temporary project and re-read both through Task 11.

~~~ts
expect(first.file).not.toBe(second.file)
expect(await readPreview(project,'t',first)).toBe(original)
~~~

- [ ] **2. Pin adjacent cases.** Test missing or malformed ID, symlink parent, collision, UTF-8 byte limit and no write outside the fixture. Verify helper output never contains the project path or environment. Check skill wording against the marker parser.
- [ ] **3. Verify red.** Run `npm test -- tests/server/preview-skill.test.ts tests/server/preview-file.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Use Superpowers writing-skills when actually authoring the skill. Require verified thread cwd and parent identity, fall back to text if unknown. Pin each directory as in Task 11, use private permissions and exclusive creation with random revision names. Hash exact bytes, never overwrite or automatically delete. Keep the distributable helper standalone and validate parity against shared fixtures. The helper must never rely on a global installation, unverified subagent shell, or existing service to run.
- [ ] **5. Integrate and exercise the boundary.** Document opt-in installation and removal, residual navigation risk, supported self-contained features, text fallback, icon notices, private Git exclusions and owner-managed retention. Record a separate disposable 0.172.0 staging check of CODEX_THREAD_ID for fresh and resumed work. No automatic changes to CLI or project instructions.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- skills/codex-web-ui-visualizations/SKILL.md skills/codex-web-ui-visualizations/scripts/save-preview.mjs tests/server/preview-skill.test.ts README.md docs/operations.md tests/server/preview-file.test.ts
git diff --cached --check
git commit -m "Supply an optional local visualization skill and retention guide" -- skills/codex-web-ui-visualizations/SKILL.md skills/codex-web-ui-visualizations/scripts/save-preview.mjs tests/server/preview-skill.test.ts README.md docs/operations.md tests/server/preview-file.test.ts
~~~

### Task 15 — Two-device integration and approval continuity

**Files**

- Create `tests/e2e/workspace-020.spec.ts`
- Modify `tests/e2e/continuity.spec.ts`, `tests/e2e/fixture.ts`, `tests/fixtures/fake-codex.mjs`, `tests/e2e/pwa.spec.ts`, `tests/fixtures/approval.ts`
- Test `tests/e2e/workspace-020.spec.ts`, `tests/e2e/continuity.spec.ts`, `tests/e2e/preview.spec.ts`, `tests/e2e/pwa.spec.ts`

**Interfaces**

- Use startFixture(), signIn(page, fixture) and fixture.app.runtime.current with synthetic fixture-only methods. Drive both desktop and touch contexts through the real loopback HTTPS harness.
- Test-only fixture calls for title changes, reviewer settings, usage, plugin failures, stream chunks and status counters. No production routes or real elevated commands.

- [ ] **1. Write the failing case.** Open desktop and phone, change reviewer during work and open Settings. Close all devices with pwd awaiting a decision, then reconnect on the phone and answer once.

~~~ts
await expect(phone.getByRole('button',{name:'Allow once'})).toHaveCount(1)
expect(status.receivedDecisions).toEqual([{decision:'accept'}])
expect(completedCommands).toEqual(['pwd'])
~~~

- [ ] **2. Pin adjacent cases.** Also run same-thread rename conflicts with off-page search, offline transitions, two-device reviewer revision conflicts, sparse usage with reset, plugin empty versus failure, theme independence, attachment and focus return, wide streaming tables and historical previews. Assert no page overflow at 320 and 389 CSS pixels and desktop width.
- [ ] **3. Verify red.** Run `npm run build && npm run test:e2e -- tests/e2e/workspace-020.spec.ts tests/e2e/continuity.spec.ts tests/e2e/preview.spec.ts tests/e2e/pwa.spec.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Extend only synthetic child controls and harness helpers needed by these tests. Reuse approval fixtures and existing receipt-loss scenarios. Cover malformed decision lists, exact order, single-click session actions, Back, persistent confirmation, stale controls, synchronized dismissal, retained explanations and no replay after crashes.
- [ ] **5. Integrate and exercise the boundary.** Run both projects with local HTTPS and service workers enabled for PWA privacy checks. Inspect caches for public versioned assets only. Preserve existing assertions. When an integration test reveals a regression, add a focused failing test in its owning module before repairing that module and rerunning the browser case.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- tests/e2e/workspace-020.spec.ts tests/e2e/continuity.spec.ts tests/e2e/fixture.ts tests/fixtures/fake-codex.mjs tests/e2e/pwa.spec.ts tests/fixtures/approval.ts tests/e2e/preview.spec.ts
git diff --cached --check
git commit -m "Exercise six features across desktop and phone without replay" -- tests/e2e/workspace-020.spec.ts tests/e2e/continuity.spec.ts tests/e2e/fixture.ts tests/fixtures/fake-codex.mjs tests/e2e/pwa.spec.ts tests/fixtures/approval.ts tests/e2e/preview.spec.ts
~~~

### Task 16 — Release identity, documentation and verification

**Files**

- Create `tests/server/release.test.ts`
- Modify `package.json`, `package-lock.json`, `README.md`, `docs/operations.md`
- Test `tests/server/release.test.ts`, `tests/server/boot.test.ts`, `tests/server/transport.test.ts`

**Interfaces**

- Use Task 8 webVersion and clientInfo.version plus package and both root lockfile version entries.
- One consistent 0.2.0 build identity, release checklist and evidence record in the implementation handoff.

- [ ] **1. Write the failing case.** Read metadata and inspect About and native initialization in synthetic boot. Update the existing 0.1.1 identity assertion in transport.test.ts to 0.2.0 first.

~~~ts
expect([pkg.version,lock.version,lock.packages[''].version,clientInfo.version,about.webVersion]).toEqual(Array(5).fill('0.2.0'))
~~~

- [ ] **2. Pin adjacent cases.** Test unavailable CLI version and disconnected browser versus unavailable child. Rehearse schema 6 upgrade with an independent temporary backup. Confirm an old-version reader rejects version 7 and the backup reopens at 6.
- [ ] **3. Verify red.** Run `npm test -- tests/server/release.test.ts tests/server/boot.test.ts tests/server/transport.test.ts`. Expect failure at the new assertion or missing feature export. Resolve harness failures separately.
- [ ] **4. Implement the contract.** Update only intended release identifiers with npm version 0.2.0 --no-git-tag-version --ignore-scripts. Document new interactions, native compatibility, optional failures, old-client refresh, backup and rollback, release gates and remaining staging evidence. Check example commands without touching a live instance.
- [ ] **5. Integrate and exercise the boundary.** After the focused checks in step 6 run the final gate below before committing. Attach actual results and outstanding manual checks to the review. No automatic rollout, tag, configuration changes or push. Retain the prior notice and session lifecycle checks unmodified.
- [ ] **6. Verify green.** Repeat step 3 and run `npm run check`. Expect zero failures and no type errors.
- [ ] **7. Commit the reviewed paths.**

~~~sh
git add -- tests/server/release.test.ts package.json package-lock.json README.md docs/operations.md tests/server/boot.test.ts tests/server/transport.test.ts
git diff --cached --check
git commit -m "Prepare Codex Web UI 0.2.0 release metadata and operating checks" -- tests/server/release.test.ts package.json package-lock.json README.md docs/operations.md tests/server/boot.test.ts tests/server/transport.test.ts
~~~

## Final gate and handoff

- [ ] Verify the working tree, intended files and dependency diff. Confirm Node 24, npm and CLI versions. Recheck default and experimental generated schemas in a disposable isolated home for the exact target. Compare fixture shapes, especially approval lists, reviewer routing and sparse usage, without querying live data.
- [ ] Run `npm run check`. Both TypeScript checks must exit zero.
- [ ] Run `npm test`. All synthetic server and web suites must pass, including original approvals, operations, images, projects, models, predictions and notices.
- [ ] Run `npm run build`. Confirm the client and server bundles plus the build version read correctly in the fixture.
- [ ] Run `npm run test:e2e` with the host's documented Playwright environment inside its subshell. Verify both chromium and mobile-webkit projects ran with no unexpected skips. Rebuild and repeat affected gates after fixes.
- [ ] Use Superpowers verification-before-completion and review the diff against the design matrix. Report command outputs, browser counts, limitations and skipped checks. Keep manual CLI round trips, reviewer enforcement, physical-device behavior, recovery, proxy checks and skill identity checks pending until separately verified on authorized disposable staging. Previous 0.1.1 live checks are historical evidence only.
- [ ] Stop for owner review. No execution of production steps here. A later authorized release uses an independent SSH session after all active turns finish, a pre-migration backup, the operations guide and separate service and Codex health checks.

## Coverage index

| Specification | Tasks |
| --- | --- |
| Continuity, approval regression, security and release gates | 3, 4, 6, 9, 11–16 |
| Names and reconnect | 1, 2, 15 |
| Usage, Settings and plugin failures | 5–9, 15 |
| GFM history, streaming and hostile content | 10, 13, 15 |
| Preview format, isolation, companion skill and retained revisions | 11–15 |
| Reviewer selection, migration and handoff | 3, 4, 15, 16 |
