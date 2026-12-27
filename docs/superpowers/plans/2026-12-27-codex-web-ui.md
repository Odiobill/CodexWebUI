# Codex Web UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one owner start Codex work on a Linux VPS, close every browser and continue the same project conversation from another device.

**Architecture:** A single systemd user service serves the React build, authenticates browser requests and owns one persistent Codex App Server child over stdio. HTTP carries commands and snapshots, while a same-origin WebSocket carries sequenced updates. Codex owns history and execution. SQLite holds application metadata.

**Tech Stack:** Node.js 24 LTS, TypeScript (strict ESM), npm, Fastify, ws, node:sqlite, argon2, Zod, React, Vite, Vitest, Testing Library and Playwright.

**Spec:** [Approved first-release design](../specs/2026-12-27-codex-web-ui-design.md) · [Interactive visual reference](../specs/2026-12-27-workspace-mockup.html). Read both before execution.

## Global Constraints

- One ordinary Linux user, one owner password, one persistent child. Inherit CLI home, identity, configuration, permissions, skills and plugins. No new sandbox, public RPC endpoint or configuration UI.
- Every conversation belongs to a registered directory. Existing and new threads share Codex IDs with the CLI. Sequential CLI handoff only. Never read or edit private Codex storage directly.
- Require non-whitespace text for the first send. Never persist drafts. Accept PNG, JPEG and WebP, up to four images and 10 MiB each, subject to tighter runtime limits.
- Different threads may run concurrently in the same project. One active turn per thread. Closing all clients never stops work. Never automatically approve, replay an ambiguous action or queue offline sends.
- Use Argon2id, opaque revocable cookies with an absolute expiry of 30 days, a private listener and one configured HTTPS origin. Keep credentials and content out of logs, URLs and offline caches. Send search terms and filesystem paths in authenticated request bodies.
- Native predictions are optional. Defer push, inline diffs, passkeys and TOTP. Exclude shell, file manager, Git tools, accounts for other users and admin screens. Production deployment is a separate operator action.
- Use synthetic fixtures, temporary homes and isolated SQLite files by default. No real accounts, model calls, operator directories or live proxy changes in automated tests.

## Review Focus

1. A response disappears after Codex accepts a first send. Reconnection must recover its identity without opening another thread (Task 6).
2. A stale phone answers a reused request ID after a restart. No stale reply can reach the new process (Task 7).
3. Login revocation reaches an already open socket before more content can be delivered, even with no incoming browser traffic (Task 8).
4. A directory is swapped between preview and registration or between visits. Require explicit confirmation of the new identity (Task 3).
5. A composition keyboard finishes a character with Enter while a late suggestion arrives. The draft must survive and nothing should send (Task 12).

---

## File map and execution conventions

| Path | Responsibility |
| --- | --- |
| `src/server/{main,app,config,store}.ts` | Process lifecycle, dependency composition, environment and migrations |
| `src/server/{auth,owner,projects,images}.ts` | Session boundary, SSH management commands, directory identity and upload checks |
| `src/server/codex/{transport,protocol,history,turns,requests,predictions}.ts` | Sole adapter for CLI messages, typed operations and normalization |
| `src/server/{operations,live,routes}.ts` | Mutation ledger, in-memory events and authenticated HTTP routes |
| `src/shared/{api,events}.ts` | Validated wire contracts, no server imports |
| `src/web/` | API client, reconnect logic, React views, CSS and install assets |
| `tests/{server,web,fixtures,e2e}/` | Service tests, component tests, fake CLI and browser release scenarios |
| `deploy/` and `docs/operations.md` | User unit, proxy examples, install and recovery |

Each task extends the preceding working tree. Paths in **Files** are new on first use and modified thereafter. Add dependencies with `npm install --save-exact` (use `-D` for dev tools) and include manifest and lockfile changes in that task's commit. Wire each new route into `app.ts` and each screen into `App.tsx` as introduced. Commit only task files, inspecting `git diff --cached --check` and `git diff --cached --stat` first.

Use string IDs, integer Unix milliseconds and opaque cursors. In `src/shared/api.ts` define `Page<T> = {items:T[], next:string|null}`, `Target = {projectId:string, threadId:string}`, `Choice = {model:string, effort:string}` and `Failure = {code:string, message:string, retryable:boolean}`. All routes below are under `/api`. Derive wire types from strict Zod schemas. Return 400 on malformed input, 401 on absent session, 403 on origin/CSRF failures, 404 on unknown resources, 409 on stale state and 503 on runtime outage. The snippets specify test names and assertions. Build their local fixtures in the named test files, calling the real module under test. Exercise HTTP with Fastify injection and WebSocket upgrades on an ephemeral listener. Verify the intended failure before implementing each behavior. If an integration case already passes, preserve it as a regression check.

### Task 1: Boot a private service and serve a built shell

**Files:** `package.json`, `package-lock.json`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `index.html`, `src/shared/api.ts`, `src/server/{main,app,config,store}.ts`, `src/web/{main,App}.tsx`

**Test:** `tests/server/boot.test.ts`

**Interfaces:** Environment → `readConfig(env:NodeJS.ProcessEnv):Config` with `origin,host,port,stateDir,codexPath`. `openStore(dir:string):DatabaseSync` and `buildApp(config:Config,db:DatabaseSync):FastifyInstance`.

- [ ] **1. Define the failing cases.** Initialize npm and strict TS builds. Define `test` as `vitest run`, `check` as both TS checks without emission, `build` as Vite plus server tsc, `start` as `node dist/server/main.js`. Install the core and test dependencies. Add the test before the modules.

```ts
it("boots twice on one private state directory", async () => {
  expect(secondVersion).toBe(firstVersion)
  expect((await app.inject("/ready")).statusCode).toBe(200)
  expect(() => readConfig({...env, HOST:"0.0.0.0"})).toThrow()
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/boot.test.ts` must fail for missing bootstrap exports.
- [ ] **3.** Implement the three interfaces above and the process entry point in `main.ts`. Read `ORIGIN` (required HTTPS), `HOST` (127.0.0.1 or explicit private address), `PORT` (8787), `STATE_DIR` (~/.local/state/codex-web-ui) and `CODEX_PATH` (codex on PATH).
- [ ] **4.** Create a 0700 state directory with versioned transactions, foreign keys and private file permissions. Set server tsc rootDir to `src` and outDir to `dist`. Limit Vite cleanup to `dist/web`. Serve a minimal login shell from `dist/web` with @fastify/static. No SPA fallback on API paths. Restrict Vitest discovery to tests/server and tests/web. Close resources on SIGTERM.
- [ ] **5. Verify green.** `npm test -- tests/server/boot.test.ts` must pass. `npm run check && npm run build` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Bootstrap a private web service with repeatable SQLite migrations"`.

### Task 2: Authenticate one owner and revoke sessions

**Files:** `src/server/{auth,owner,app,store}.ts`, `src/shared/api.ts`

**Test:** `tests/server/auth.test.ts`

**Interfaces:** Task 1 store → `installAuth(app:FastifyInstance,db:DatabaseSync,config:Config):Auth` exposing `authenticate(req:IncomingMessage):Session|null` and `valid(id:string):boolean`. `runOwner(args:string[],db:DatabaseSync):Promise<void>`.

- [ ] **1. Define the failing cases.** Add tests for hidden input, salted hashes, host-only cookies, logout, per-device revocation, redacted logs and denied unauthenticated API routes.

```ts
it("invalidates sessions on password reset and at day 30", async () => {
  expect(validAfter(30 * 86400000)).toBe(false)
  expect(await statusesAfterReset()).toEqual([401,401])
  expect(await mutateWithForeignOrigin()).toBe(403)
  expect(await mutateWithoutCsrf()).toBe(403)
  expect(await sixthFailedLogin()).toBe(429)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/auth.test.ts` must fail for unprotected owner operations.
- [ ] **3.** Implement `npm run owner -- password`, `npm run owner -- sessions` and `npm run owner -- revoke <id>` against the same database via `node dist/server/owner.js` with hidden confirmation, no password in argv. Use argon2id and rate-limit failures to five per minute with recovery. Save only digests of random 32-byte tokens. Reject expired sessions without extending expiry on use.
- [ ] **4.** Add `POST /login`, `GET /session` and `POST /logout`. Set `__Host-session` with Path=/, Secure, HttpOnly and SameSite=Strict. Require exact Origin for mutations including login and a session-bound CSRF header after login. Expose a CSRF nonce in the authenticated session response and send it as `X-CSRF-Token`. Reset deletes all sessions. Apply no-store to API responses and restrict resource loading to self with local image previews.
- [ ] **5. Verify green.** `npm test -- tests/server/auth.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Protect the owner API and support SSH session recovery"`.

### Task 3: Register directories by identity

**Files:** `src/server/{projects,store,app}.ts`, `src/shared/api.ts`

**Test:** `tests/server/projects.test.ts`

**Interfaces:** Authenticated app → `preview(path:string,create:boolean):Promise<Preview>`, `register(name:string,preview:Preview):Promise<Project>` and `requireProject(id:string):Promise<Project>`. Project has `id,name,path,available`. Inject `busy(id:string):boolean`.

- [ ] **1. Define the failing cases.** Cover missing parents, files, denied access, existing versus explicit creation, nested roots, rename, reconnection and removal leaving files intact.

```ts
it("rejects replaced targets and aliases", async () => {
  expect(await confirmAfterSwap()).toBe(409)
  expect(await registerAlias()).toBe(409)
  expect(await reopenReplacedDirectory()).toMatchObject({available:false})
  expect(await removeBusyProject()).toBe(409)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/projects.test.ts` must fail for stale or duplicate directory accepted.
- [ ] **3.** Implement `GET/POST /projects`, `POST /projects/preview`, `PATCH/DELETE /projects/:id` and `POST /projects/:id/reconnect`. Expand only ~/ or absolute paths. Bind preview to the session with a short-lived opaque handle for the resolved path, access check and device/inode strings. Compare identity before creating or registering. For creation bind parent identity plus one new basename, then mkdir without recursion.
- [ ] **4.** Revalidate on confirm and before every use. Store canonical path with a unique constraint. Removal deletes only the registration. Check busy state atomically with registration changes, including in-flight first sends.
- [ ] **5. Verify green.** `npm test -- tests/server/projects.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Register and revalidate project directories without touching history"`.

### Task 4: Own a persistent Codex process

**Files:** `src/server/codex/{transport,protocol}.ts`, `src/server/{app,main}.ts`, `tests/fixtures/fake-codex.mjs`

**Test:** `tests/server/transport.test.ts`

**Interfaces:** Config → `connect(config:Config):Promise<Rpc>`. Rpc has `generation:string`, `call(method:string,params:unknown):Promise<unknown>`, `reply(id:string|number,value:unknown):void`, `onFrame(fn:(frame:Frame)=>void):()=>void` and `close():Promise<void>`. Frame includes notifications, requests and exit.

- [ ] **1. Define the failing cases.** Use a scripted child supporting partial lines, concurrent calls, server requests, broken pipes, malformed frames and exit. Assert missing credentials yield actionable SSH guidance.

```ts
it("matches split, reversed replies and invalidates on exit", async () => {
  expect(await reversedCalls()).toEqual(["first","second"])
  expect(initializations).toBe(1)
  await expect(outstanding).rejects.toMatchObject({code:"runtime_lost"})
  expect(restarted.generation).not.toBe(original.generation)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/transport.test.ts` must fail for unmatched frames or stale generation.
- [ ] **3.** Check `codex app-server generate-json-schema --out <temporary-dir>` against the installed stable schema before mapping frames. Spawn `codex app-server` without a shell in the service profile, initialize then send initialized. Bound newline framing and pending calls, respect backpressure, keep stderr separate and redact diagnostics.
- [ ] **4.** Assign a fresh UUID per child. Fail pending writes as uncertain on lost replies. Restart with bounded backoff and expose authenticated runtime status and manual retry. A browser never owns the child.
- [ ] **5. Verify green.** `npm test -- tests/server/transport.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Supervise one Codex App Server over stdio"`.

### Task 5: Share CLI history by project

**Files:** `src/server/codex/history.ts`, `src/server/{routes,app}.ts`, `src/shared/api.ts`

**Test:** `tests/server/history.test.ts`

**Interfaces:** Rpc + `requireProject` → `list(projectId:string,q:string,cursor?:string):Promise<Page<Summary>>`, `read(target:Target,cursor?:string):Promise<Page<Turn>>` and `resume(target:Target):Promise<void>`. Summary extends Target with `title,updatedAt,state`. Turn has `id,state,items` with stable item IDs.

- [ ] **1. Define the failing cases.** Exercise two pages, search, empty threads, nested paths, archived, batch, agent and foreign IDs. Verify project removal and re-registration leave CLI history usable.

```ts
it("resumes the CLI ID after an external follow-up", async () => {
  expect(visibleIds).toEqual(["cli-alias","pwa"])
  expect(callsBeforeSend).not.toContain("thread/start")
  expect(latestItem.text).toBe("from CLI")
  expect(resumedIds).toEqual(["cli-alias"])
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/history.test.ts` must fail for missing CLI history or wrong ID.
- [ ] **3.** Implement `POST /projects/:id/threads/search` and `GET /projects/:id/threads/:tid`. Page `thread/list` in update order with explicit cli, vscode and appServer sources. Canonicalize candidate working directories before matching and paginating visible results, including alias paths. Check membership again with `thread/read`. Use `thread/turns/list` and `thread/items/list` for history. Keep active or waiting threads subscribed. Verify real user input before showing empty-looking entries.
- [ ] **4.** Release idle subscriptions and reload the latest saved state via `thread/resume` before continuation. Test fresh history after an independent CLI edit.
- [ ] **5. Verify green.** `npm test -- tests/server/history.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "List and resume native Codex history across clients"`.

### Task 6: Submit turns once and control active work

**Files:** `src/server/{operations,store,routes,projects}.ts`, `src/server/codex/turns.ts`, `src/shared/api.ts`

**Test:** `tests/server/turns.test.ts`

**Interfaces:** Rpc, Task 5 history → `submit(input:Send):Promise<Receipt>` and `stop(target:Target,turnId:string):Promise<void>`. Send carries `opId,projectId,text`, optional `threadId,choice,expectedTurnId`. Receipt has `opId,state,threadId?,turnId?`.

- [ ] **1. Define the failing cases.** Test whitespace, partial creation with known rejection, competing devices, distinct simultaneous threads, stale Stop/Steer IDs and operation ID reuse with a changed target.

```ts
it("does not repeat an accepted first send after lost acknowledgement", async () => {
  expect(await retryAfterLoss()).toMatchObject({state:"uncertain"})
  expect(count("thread/start")).toBe(1)
  expect(count("turn/start")).toBe(1)
  expect(count("turn/steer")).toBe(0)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/turns.test.ts` must fail for duplicate work or wrong turn targeted.
- [ ] **3.** Implement `POST /turns`, `GET /operations/:id` and `POST /stop`. Reserve UUIDs transactionally before RPC. Store target, phase, generation and returned IDs immediately. Bind retries to the original action and reject mismatches. Prune settled entries after 30 days. Bound outstanding entries and refuse new submissions at capacity until unresolved entries are reconciled. Store no bodies or images.
- [ ] **4.** Require non-whitespace first text on the server before any RPC. Use `clientUserMessageId` for correlation where supported. Reject plain-text requests above 256 KiB with 413. Serialize per-thread mutations. First send uses `thread/start` with registered cwd then `turn/start`. Reuse an empty ID on explicit retry of a known rejection. Refresh idle threads, reject stale starts and use `turn/steer` only with the expected active ID. Validate the ID for `turn/interrupt`. Reconcile uncertain outcomes with history before permitting explicit resubmission.
- [ ] **5. Verify green.** `npm test -- tests/server/turns.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Deduplicate submissions and support concurrent steerable turns"`.

### Task 7: Resolve interactive requests exactly once

**Files:** `src/server/codex/requests.ts`, `src/server/{routes,projects}.ts`, `src/shared/events.ts`

**Test:** `tests/server/requests.test.ts`

**Interfaces:** Rpc frames → `pending():Pending[]` and `answer(key:RequestKey,decision:Decision):void`. RequestKey combines `generation,projectId,threadId,requestId` with original RPC ID type. Pending adds discriminated request kind, scope, text, fields and allowed decisions.

- [ ] **1. Define the failing cases.** Fixture every approval type, required boolean false, typed user input, MCP choices, decline, cancel, expiry, unsupported forms and invalid scope. Ensure a browser disconnect sends no response.

```ts
it("rejects a stale phone after a request ID is reused", async () => {
  expect(await replyFromOldChild()).toBe(409)
  expect((await concurrentReplies()).sort()).toEqual([200,409])
  expect(repliesToNewChild).toHaveLength(1)
  expect(defaultConsent).toBe(false)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/requests.test.ts` must fail for stale decision accepted.
- [ ] **3.** Map `item/{commandExecution,fileChange,permissions}/requestApproval`, `item/tool/requestUserInput` and `mcpServer/elicitation/request` from actual schemas. Validate decision and fields at `POST /answers`.
- [ ] **4.** Claim synchronously before writing, never replay on write failure. Remove on reply, `serverRequest/resolved`, turn termination or child exit. Do not log form values. Keep unsupported responses explicit, publish a visible explanation and prevent removal of a waiting project.
- [ ] **5. Verify green.** `npm test -- tests/server/requests.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Bind pending Codex decisions to the correct process and thread"`.

### Task 8: Stream live state and reconcile disconnects

**Files:** `src/shared/events.ts`, `src/server/{live,routes,auth,app,store}.ts`

**Test:** `tests/server/live.test.ts`

**Interfaces:** Auth, Rpc, history and pending → `publish(change:Change):void`, `snapshot(target?:Target):Promise<Snapshot>`. Envelope contains `generation,seq,change`. Snapshot contains `generation,seq,projects,summaries,turns,partials,pending,runtime`. Use per-generation increasing sequence numbers.

- [ ] **1. Define the failing cases.** Add tests for foreign Origin, expired cookies, no-client progress, two active directories, racing read markers, server exit and an event arriving during a slow snapshot.

```ts
it("stops delivery to revoked sockets before the next broadcast", async () => {
  expect(revoked.framesAfterReset).toHaveLength(0)
  expect(revoked.closed).toBe(true)
  expect(child.killCount).toBe(0)
  expect(await afterReopen()).toMatchObject({partial:"still running",pendingCount:1})
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/live.test.ts` must fail if a revoked connection receives data.
- [ ] **3.** Upgrade `/api/live` only with a valid session and exact origin. Use ws without client RPCs. Validate on broadcast and by timer for externally revoked idle sessions. Normalize activity, text, tool output, terminal states and requests by stable IDs. Retain active state independently of sockets.
- [ ] **4.** At `GET /snapshot` capture a starting cursor before loading history. Replay all concurrent changes from a bounded buffer onto that history, overlay live items and return the resulting cursor. Repeat on overflow or generation change. Merge by ID with cumulative text and offset to avoid duplicate deltas. Expose a non-blocking warning in snapshots when a sibling thread is active. Cap per-client queues and disconnect slow readers for resync. `POST /read` acknowledges a specific completed turn for all devices. Mark old active work unknown on child exit and invalidate requests.
- [ ] **5. Verify green.** `npm test -- tests/server/live.test.ts` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Synchronize live progress and recover pending questions across devices"`.

### Task 9: Connect the browser and navigate projects

**Files:** `src/web/{App,Navigation,ProjectDialog}.tsx`, `src/web/{client,session,workspace}.ts`, `src/web/theme.css`

**Test:** `tests/web/navigation.test.tsx`

**Interfaces:** Tasks 2–8 → `request<T>(path:string,init?:RequestInit):Promise<T>`, `useWorkspace(target?:Target):Workspace` and `merge(snapshot:Snapshot,events:Envelope[]):Snapshot`. Workspace exposes snapshot, connection state, pagination and refresh.

- [ ] **1. Define the failing cases.** Add jsdom tests for login, logout, deep links, last selection, chooser, aliases, preview confirmation, reconnect directory, rename, busy removal, drawer focus, search and pagination.

```ts
it("applies buffered changes once and resyncs on a gap", async () => {
  expect(textAfter([seq8,seq8,seq9])).toBe("hello")
  expect(snapshotRequestsAfterGap()).toBe(2)
  expect(await fallbackAfterRemoval()).toBe("Add project")
})
```

- [ ] **2. Verify red.** `npm test -- tests/web/navigation.test.tsx` must fail for gap or navigation fallback mismatch.
- [ ] **3.** Build the login, project preview and confirmation, rename, remove, reconnect and chooser screens. Include the session CSRF nonce on writes. Route by project/thread IDs, validate before restoring device selection, persist only IDs and theme locally.
- [ ] **4.** Open one socket before fetching snapshots. Buffer, discard through watermark, merge newer events, reload on gaps/generation changes, retry with jitter capped at 30 s, refresh on focus and project open. Show stale state offline, preserve in-memory drafts and disable mutations. Show SSH setup errors and an explicit runtime retry. Clear private state on logout. Reproduce the reference sidebar and phone drawer, collapsed attention cues, accessible labels, appearance overrides and connection banner.
- [ ] **5. Verify green.** `npm test -- tests/web/navigation.test.tsx` must pass. `npm run check && npm run build` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Restore an authenticated responsive workspace and resync after gaps"`.

### Task 10: Read conversations and answer questions

**Files:** `src/web/{App,Conversation,RequestForm}.tsx`, `src/web/theme.css`

**Test:** `tests/web/conversation.test.tsx`

**Interfaces:** Workspace + Task 7 schemas → `Conversation({target,workspace}:ConversationProps)` and `RequestForm({request,onAnswer}:RequestProps)`, where `onAnswer(key:RequestKey,decision:Decision):Promise<void>`.

- [ ] **1. Define the failing cases.** Cover explicit false versus missing input, scope labels, typed decisions, stale forms, declined prompts, long code, hostile links, paging, scroll anchoring and hidden-tab read markers.

```ts
it("renders consent without granting it or executing transcript HTML", async () => {
  expect(consent.checked).toBe(false)
  expect(document.querySelector("article img, article script")).toBeNull()
  expect(submitted).toHaveLength(0)
  expect(await secondDeviceOutcome()).toBe("Already answered")
})
```

- [ ] **2. Verify red.** `npm test -- tests/web/conversation.test.tsx` must fail for unsafe output or consent state.
- [ ] **3.** Render normalized Markdown with react-markdown, raw HTML and external media disabled, explicit safe link protocols and plain tool text. Implement code copy, Copy thread ID, expandable output, status labels and inline forms.
- [ ] **4.** Keep consent defaults and response choices exact, disable pending buttons while submitting, then reconcile stale responses. Mark read only when the latest result is visible. Preserve position when paging backwards or reading above live output.
- [ ] **5. Verify green.** `npm test -- tests/web/conversation.test.tsx` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Display safe transcripts and inline Codex decisions"`.

### Task 11: Compose, steer and recover drafts

**Files:** `src/web/{App,Composer}.tsx`, `src/web/drafts.ts`, `src/web/theme.css`

**Test:** `tests/web/composer.test.tsx`

**Interfaces:** Workspace + Task 6 → `Composer(props:ComposerProps)` with `projectId,threadId?,activeTurnId?,workspace` and `onCreated(target:Target):void`. `sendDraft(input:Send):Promise<Receipt>` tracks operation identity.

- [ ] **1. Define the failing cases.** Exercise ordinary Enter, multiline, mobile submit, duplicate clicks, interrupted Stop, a non-blocking busy-directory warning, text retention and a lost acknowledgement across reload.

```ts
it("does not create empty chats or auto-steer a racing turn", async () => {
  expect(await callsAfterAbandoning("   ")).toEqual([])
  expect(await sendsDuringOffline()).toBe(0)
  expect(await raceOutcome()).toBe("refresh")
  expect(steerCalls).toBe(0)
})
```

- [ ] **2. Verify red.** `npm test -- tests/web/composer.test.tsx` must fail for unintended send or empty thread.
- [ ] **3.** Implement local drafts keyed by project and optional thread. Guard Enter with `!event.isComposing`. Require a real first message. Keep the composer above the virtual keyboard and safe area. Disable competing sends until resolved.
- [ ] **4.** Save only outstanding operation IDs in session storage. Query operation state and fresh history on uncertainty, expose an explicit retry after reconciliation and clear only acknowledged input. Label active actions Steer and Stop and capture their expected turn ID. Switch to the returned thread without creating placeholder rows.
- [ ] **5. Verify green.** `npm test -- tests/web/composer.test.tsx` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Send local drafts and control active turns without duplicate chats"`.

### Task 12: Choose models and optionally suggest a prompt

**Files:** `src/server/codex/{turns,predictions}.ts`, `src/server/{store,routes}.ts`, `src/shared/{api,events}.ts`, `src/web/{Composer,ModelPicker}.tsx`

**Test:** `tests/server/models.test.ts`, `tests/web/models.test.tsx`

**Interfaces:** Task 6 Send and Task 8 events → `choices(target?:Target):Promise<ModelOptions>` with effective choice and supported efforts. `predict(target:Target,sourceTurnId:string):Promise<void>` emits a matching prediction or nothing.

- [ ] **1. Define the failing cases.** Test paged models, invalid effort, CLI defaults, vanished choices, two devices, changed turn, cancellation, typed text, tap, Escape, unsupported prediction and null results. Run server cases in the server file and keyboard cases in the web file.

```ts
it("keeps IME input when a prediction arrives during composition", async () => {
  expect(await composeThenPredict("東京")).toEqual({draft:"東京",sent:0})
  expect(await acceptWithTab()).toMatchObject({editable:true,sent:0})
  expect(await choicesAfterSteer()).toEqual(previous)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/models.test.ts tests/web/models.test.tsx` must fail for draft changed or unsupported model persisted.
- [ ] **3.** Use `model/list` and runtime settings for `GET /models`. Persist explicit choices per existing thread via `PUT /choice` and broadcast changes. Keep unsent new choices local until first send. Revalidate at normal turn start, report fallback and leave steer/config untouched.
- [ ] **4.** Isolate `thread/prediction/request` and `thread/prediction/updated` behind a disabled-by-default capability until verified. If unsupported, omit prediction traffic and controls. Drop empty or failed suggestions, ignore late results after typing and dismiss on Escape. After successful completion match both thread and turn, then allow Tab or tap to insert editable text only in an untouched composer.
- [ ] **5. Verify green.** `npm test -- tests/server/models.test.ts tests/web/models.test.tsx` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Keep model choices per thread and isolate optional suggestions"`.

### Task 13: Attach and display images safely

**Files:** `src/server/{images,routes}.ts`, `src/server/codex/{turns,history}.ts`, `src/shared/api.ts`, `src/web/{Composer,Conversation,Attachments}.tsx`

**Test:** `tests/server/images.test.ts`, `tests/web/images.test.tsx`

**Interfaces:** Extend Task 6 Send with optional image inputs. `decodeImages(parts:AsyncIterable<Upload>):Promise<ImageInput[]>` returns validated inline PNG/JPEG/WebP data URLs. Browser `Attachments({files,onChange}:AttachmentProps)` uses `File[]`.

- [ ] **1. Define the failing cases.** Use valid padded image fixtures, a forged filename and truncated bytes. Test paste, drag, gallery, camera, removal, image-only first send rejection, failed upload retention and historical remote/path placeholders.

```ts
it("enforces count, format and byte boundaries", async () => {
  expect(await submitImages(4,10*1024*1024)).toBe(200)
  expect(await submitImages(5,1)).toBe(413)
  expect(await submitImages(1,10*1024*1024+1)).toBe(413)
  expect(await mislabeledSvg()).toBe(415)
})
```

- [ ] **2. Verify red.** `npm test -- tests/server/images.test.ts tests/web/images.test.tsx` must fail for boundary violations.
- [ ] **3.** Extend `POST /turns` to accept authenticated multipart input via @fastify/multipart with bounded fields, 40 MiB file total and tighter limits when required. Validate bytes with sharp before passing inline image input to Codex. Set separate multipart limits instead of applying the JSON body limit. Reject excess pixels and non-image content.
- [ ] **4.** Keep object URLs in memory, revoke on removal/unmount and never persist uploads. Render only validated inline history images with a placeholder otherwise.
- [ ] **5. Verify green.** `npm test -- tests/server/images.test.ts tests/web/images.test.tsx` must pass. `npm run check` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Add bounded image attachments and local previews"`.

### Task 14: Make the workspace installable

**Files:** `index.html`, `public/{manifest.webmanifest,sw.js,icon-192.png,icon-512.png,maskable-512.png}`, `src/web/main.tsx`, `src/server/app.ts`, `playwright.config.ts`, `tests/e2e/fixture.ts`

**Test:** `tests/e2e/pwa.spec.ts`

**Interfaces:** Vite build + Task 4 fixture → `startFixture():Promise<Fixture>` with temporary state, local HTTPS proxy, fake child and cleanup. `npm run test:e2e` runs Playwright against the production build.

- [ ] **1. Define the failing cases.** Define `test:e2e` as `playwright test`, install the matching Playwright browsers and define Chromium and mobile WebKit projects, with reduced motion and keyboard coverage. Sign in, open a conversation, go offline and reload before checking the fallback. Check both reference sizes and long labels.

```ts
test("keeps authenticated content out of offline caches", async ({page}) => {
  expect(await manifestDisplay(page)).toBe("standalone")
  expect(await cachedPrivateUrls(page)).toEqual([])
  await expect(page.getByText("Connection required")).toBeVisible()
})
```

- [ ] **2. Verify red.** `npm run build && npm run test:e2e -- tests/e2e/pwa.spec.ts` must fail for missing manifest or offline response.
- [ ] **3.** Provide original maskable and standard icons, manifest, theme metadata and a minimal service worker in the build output.
- [ ] **4.** Precache only fingerprinted public assets with version cleanup. Never cache HTML containing owner data, API responses, prompts or images from chats. Show a static connection-required response on failed navigation. Verify in-page reconnect and sign-out clearing private UI.
- [ ] **5. Verify green.** `npm run build && npm run test:e2e -- tests/e2e/pwa.spec.ts` must pass. `npm run check && npm run build` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Support installed launch and network-only private data"`.

### Task 15: Prove continuity and ship operator instructions

**Files:** `deploy/{codex-web-ui.service,Caddyfile.example,environment.example}`, `docs/operations.md`, `README.md`, `tests/fixtures/consent-mcp.mjs`

**Test:** `tests/e2e/continuity.spec.ts`

**Interfaces:** Task 14 fixture and CLI-facing protocol → a repeatable two-browser acceptance suite, a systemd user unit and an operator verification procedure.

- [ ] **1. Define the failing cases.** Script a fake task requiring consent plus two still-running tasks across two roots. Finish the consent task before checking the two remaining tasks. Drop the first HTTP acknowledgement, close both contexts, emit partial output and a question, reopen, race replies, revoke one device and restart the child. Assert no duplicate item or turn and no valid old form. Add a local default-off MCP fixture for the manual CLI check.

```ts
test("continues after every client closes", async () => {
  expect(await visibleTurnIdsAfterReopen()).toEqual([startedId])
  expect((await answerFromTwoDevices()).sort()).toEqual([200,409])
  expect(fake.receivedDecisions).toHaveLength(1)
  expect(fake.activeAfterLogout).toBe(2)
})
```

- [ ] **2. Verify red.** `npm run build && npm run test:e2e -- tests/e2e/continuity.spec.ts` must fail for lost turn or duplicated decision.
- [ ] **3.** Package a user unit with `WantedBy=default.target`, `Restart=on-failure`, explicit PATH including `%h/.local/bin`, the ordinary user's profile and private listener. Supply a same-origin HTTPS proxy example. Verify the unit and example point to the built entry point and configured listener.
- [ ] **4.** Document clean build, hidden password setup, status, revocation, startup after logout, bridge networking, rollback with a SQLite backup, restart interruption, PWA installation and the manual gates below. Keep live deployment separate.
- [ ] **5. Verify green.** `npm run build && npm run test:e2e -- tests/e2e/continuity.spec.ts` must pass. `npm ci && npm run check && npm test && npm run build && npm run test:e2e` must exit 0.
- [ ] **6. Commit** the reviewed task files with `git commit -m "Verify cross-device continuity and document single-host operation"`.

## Release evidence

Run these checks in an authorized disposable environment after automated tests pass. Record the version, observed result and any limitation in the implementation review. Never copy real transcripts, credentials or private paths into the repository.

- [ ] **Native handoff.** Use a temporary trusted checkout, record the CLI thread ID, close the CLI, continue it in the PWA, then use `codex resume <id>`. Append one CLI turn, return and confirm it appears once. Repeat starting in the PWA. Check the CLI configuration is unchanged and abandoned drafts are absent.
- [ ] **Recovery.** With three tasks across two roots, test a real network switch and close every browser. Check both steering and stopping against the intended ID. Reopen on another device during a default-off MCP question. Verify a response reaches the fixture once. Interrupt the service in a separate disposable run and verify the UI explains the interruption.
- [ ] **Installation.** Verify the unit starts at boot and survives SSH logout. Check the proxy can reach the private listener and no public backend port is available. Test an installed phone and desktop launch, keyboard and camera, sign-out, expiry, an SSH-side reset and rollback.
- [ ] **Optional integration.** With an eligible account, check the installed experimental prediction schema and a real request. Enable only if supported and an editable suggestion is observed. Otherwise retain the plain composer and record the omission. Verify third-party plugin compatibility separately.

The first three checks gate a release. Stop before any production rollout.
