# Codex Web UI 0.1.1 Approval Compatibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an owner safely answer exactly the approvals Codex offers on either device and discover rejected requests even after closing every browser.

**Architecture:** Keep native decisions in the existing Fastify process and send React an ordered display model. Bind each answer to its pending request and validated position. Carry bounded warnings and explicit dismissals through the existing authenticated snapshot and WebSocket sequence.

**Tech Stack:** Node.js 24 LTS, npm, strict TypeScript ESM, Fastify, Zod, ws, React, Vite, Vitest, Testing Library and Playwright. No new dependencies.

**Spec:** [Approved 0.1.1 approval design](../specs/2026-12-27-codex-web-ui-0.1.1-design.md) at `dbda01e`. Read it alongside this plan and [operations](../../operations.md).

## Global Constraints

- Target Codex CLI **0.172.0**. Keep one persistent App Server child over stdio. No experimental opt-in, policy, trust, reviewer, sandbox, permission or CLI configuration changes.
- Preserve native thread IDs, sequential CLI handoff and registered directory identity. No private session files, general RPC proxy, migration or durable prompt storage.
- Require nonempty valid `availableDecisions` on every command approval. Reject the entire incompatible request. No inferred choices, automatic decisions or replay of uncertain actions.
- Only persistent execution and network rules require a second click. No session or one-time confirmation step. Preserve file, permission, user-input and MCP semantics.
- Preserve authentication, CSRF, origin checks, existing stream ordering and disconnected work. Never log raw values or put private data into URLs or offline caches.
- Keep 64 notices in service memory, with explicit synchronized dismissal. Preserve unread markers, drafts, attachments, scroll, restrained teal controls and amber attention in both themes.
- Original release **0.1.0**, patch **0.1.1**. Leave deployed files, existing history and tags untouched. Exclude 0.2.0 features and previously deferred work.
- Use only synthetic fixtures, temporary state and loopback test endpoints. No live accounts, operator data, deployment or service restart.

## Review Focus

1. An allow and a deny for the same host occur in a different order from proposals. The chosen rule must survive intact (Tasks 1–2).
2. A confirmation remains open as a phone reconnects to the same token. Require a new review, even if React batches the connection changes (Task 2).
3. A start reply and completion cross, or a request expires while the answer route awaits project verification. No late grant or second reply (Task 3).
4. Numeric `1` is reused before resolution while string `"1"` is still pending. Quarantine only the ambiguous identity, including after a delayed resolution (Task 4).
5. A device dismisses an overflow count just as another failure replaces that count. New attention must survive snapshot replay (Tasks 5–6).

---

## File map and execution order

| Boundary | Responsibility |
| --- | --- |
| `src/server/codex/command-approval.ts`, `src/shared/command-approval.ts` | New private decoder and public display/selection schemas |
| `src/server/codex/requests.ts`, `src/shared/events.ts`, `src/server/routes.ts` | Pending ownership, validation, answer and dismissal contracts |
| `src/server/codex/turns.ts`, new `src/server/codex/approval-ids.ts` | Start identity, expiry and typed ID reuse |
| New `src/shared/notices.ts`, `src/server/live.ts` | Warning state and sequenced changes |
| New `src/web/CommandApproval.tsx` and `src/web/ApprovalWarnings.tsx` | Review controls, inline explanations and banner |
| `src/web/RequestForm.tsx`, `Conversation.tsx`, `Navigation.tsx`, `App.tsx`, `theme.css` | Existing presentation, navigation and delivery states |
| `tests/server/`, `tests/web/`, `tests/fixtures/fake-codex.mjs`, `tests/e2e/continuity.spec.ts` | Native-shaped unit, integration and browser evidence |
| `package.json`, `package-lock.json`, `src/server/codex/protocol.ts`, `docs/operations.md` | Release identity and operator checks |

Execute in order after approval. Keep the public contract switch atomic in Task 2. Run focused tests red before changing the corresponding behavior, then green and `npm run check` before each commit. Use only the listed paths for each commit. Check `git diff --cached --name-only` against that task’s files first and commit by path if unrelated changes are staged. A tooling failure does not count as a failing regression. Use `npm ci` in a fresh checkout and the [README prerequisites](../../../README.md) for Playwright. Build before browser tests.

### Task 1: Verify the native boundary and decode the complete offer

**Files:** Create `src/server/codex/command-approval.ts`, `src/shared/command-approval.ts`, `tests/fixtures/approval.ts` and `tests/server/command-approval.test.ts`. Modify `src/shared/events.ts` to share the permission schema and `tests/server/requests.test.ts` for its regression.

**Interfaces:** Consume `decode(line: Buffer)` from `src/server/codex/protocol.ts` in tests. Export `commandViewSchema`, `commandSelectionSchema` and inferred `CommandView`, `CommandSelection` from the new shared file. Export `parseCommand(scope: unknown): ParsedCommand` from the server file. Scope is the parameter object after removing `threadId` and `turnId`. Export `ParsedCommand` as `{ ok: true, view: CommandView, choices: readonly NativeChoice[] } | { ok: false, reason: CommandProblem }`. Keep `NativeChoice` private to the server. Export the shared `CommandProblem` union as `"missingChoices" | "invalidChoices" | "unsupportedScope" | "terminalInput" | "humanCheckpoint"`.

- [ ] **1. Verify the target before relying on its fields.** In a subshell use a disposable home and the exact binary. The checkout-local path is an example. If absent, locate the matching binary and verify its version. Never substitute the desktop alpha.

```sh
(
  set -eu
  cli="$PWD/.local/cli/node_modules/.bin/codex"
  work=$(mktemp -d)
  export HOME="$work" CODEX_HOME="$work/profile"
  mkdir "$CODEX_HOME"
  cd "$work"
  test "$("$cli" --version)" = "codex-cli 0.172.0"
  for format in json-schema ts; do
    "$cli" app-server generate-"$format" --out "$work/$format"
    "$cli" app-server generate-"$format" --experimental --out "$work/$format-exp"
  done
  printf '%s\n' "$work"
)
```

Compare default and experimental `CommandExecutionRequestApprovalParams` properties, response unions, file and permission shapes, `JSONRPCRequest` and `ServerRequestResolvedNotification`. Expected differences include `availableDecisions` and `additionalPermissions` only in the experimental command properties. The ordinary runtime sent the list. Keep generated output outside Git.

- [ ] **2. Write decoder tests.** Export `pwdScope` from the fixture with `kind: "command"`, `itemId: "item"`, `startedAtMs: 1`, `environmentId: null`, `command: "pwd"`, `cwd: "/work"`, `reason: "Show the test directory?"`, `commandActions: [{ type: "unknown", command: "pwd" }]`, `proposedExecpolicyAmendment: ["pwd"]` and the spec’s three literal decisions. Test a decoded envelope with optional `trace`. Build network fixtures with `host: "packages.example.test"`, `protocol: "https"`, proposed allow then deny, offered deny then allow, no shell preview. Use independent expected objects.

```ts
it("preserves the three 0.172.0 choices in order", () => {
  const parsed = parseCommand(pwdScope)
  expect(parsed).toMatchObject({ ok: true, choices: pwdScope.availableDecisions,
    view: { options: [{ kind: "accept" }, { kind: "exec", prefix: ["pwd"] }, { kind: "cancel" }] } })
})
it.each([undefined, null, [], ["accept", "future"], [{ accept: true }]].map(value => ({ value })))(
  "rejects the entire invalid list %j", ({ value: availableDecisions }) => {
    expect(parseCommand({ ...pwdScope, availableDecisions }).ok).toBe(false)
  })
```

- [ ] **3. Pin the matrix.** In table-driven tests use `expect(result).toMatchObject({ok:false, reason})` for unknown nested keys, malformed/null elements, empty executable, conflicting proposal, mixed rule types, missing/mismatched network host, unknown protocol/root, missing ordinary command, `writeStdin` and `humanCommand`. For `"keeps exact rule positions and permission restrictions"` assert `expect(parsed.view.options.map(o => o.kind)).toEqual(["network","network"])` after narrowing success, first option `action: "deny"`, original host, and `expect(parsed.view.scope.additionalPermissions).toEqual(profile)`. Include glob deny, special project subpath, read/write lists, scan depth and network false. Cover absent kind, absent proposals, unused proposals, distinct prefixes without proposals, duplicate kinds, case-sensitive hosts, empty arguments after the executable and all four simple choices. Assert no raw trace or arbitrary action metadata reaches the view.
- [ ] **4. Reproduce an unsafe scope on the current handler.** In `requests.test.ts` add `"rejects an unknown permission root before offering a grant"`. Submit `item/permissions/requestApproval` with `common`, `cwd: root` and a fileSystem write entry for `{type:"special",value:{kind:"unknown",path:"future"}}`. Assert `expect(app.requests.pending()).toHaveLength(0)` and `expect(rpc.replyError).toHaveBeenCalledOnce()`. Run `npm test -- tests/server/requests.test.ts -t "unknown permission root"` and expect the current schema to admit one pending request. Run `npm test -- tests/server/command-approval.test.ts` for the new boundary. Recheck failures against a typed decoder stub before filling in validation.
- [ ] **5. Implement the shared schemas.** Move existing path and permissions definitions into the new shared file and import `permissionsSchema` back into events. Define `CommandView = { scope, options }` with validated item/start metadata, nullable callback, environment, reason, command, cwd, network context and additional permissions. Options are strict tagged objects `{kind:"accept"|"acceptForSession"|"decline"|"cancel"}`, `{kind:"exec",prefix:string[]}` or `{kind:"network",host:string,action:"allow"|"deny"}`. Selection is a strict union of `{action:"command",index:number}` and the same object with `confirmed:true`. Require a nonnegative safe integer. Export no wire objects to React.
- [ ] **6. Implement `parseCommand`.** Strictly validate the native JSON properties and known action variants. Treat absent, null or empty lists as `missingChoices`, malformed or contradictory lists as `invalidChoices` and other unsafe scope as `unsupportedScope`. Give unsupported terminal input and human checkpoints their own codes. Default omitted kind to command. Reject unsupported special roots in both command overlays and standalone permission requests. Keep the existing file and permission shapes independent of the command list. Preserve optional nulls and every restriction. Match proposals by element equality or exact host/action membership, never by position. Apply the spec’s context matrix. Keep one ordered option per native choice, retaining parsed originals separately. Omit advisory proposals and parsed action metadata from the view. Return only fixed failure categories.
- [ ] **7. Verify** `npm test -- tests/server/command-approval.test.ts tests/server/requests.test.ts`. Expect both suites green with existing routing unchanged.
- [ ] **8. Commit** `git add src/server/codex/command-approval.ts src/shared/command-approval.ts src/shared/events.ts tests/fixtures/approval.ts tests/server/command-approval.test.ts tests/server/requests.test.ts` then `git commit -m "Validate native command offers and preserve exact approval scope"`.

### Task 2: Switch command answers and the inline card together

**Files:** Modify `src/shared/events.ts`, `src/server/codex/requests.ts`, `src/web/RequestForm.tsx`, `src/web/Conversation.tsx`, `src/web/theme.css`, `tests/server/requests.test.ts` and `tests/web/conversation.test.tsx`. Create `src/web/CommandApproval.tsx`.

**Interfaces:** Consume Task 1’s decoder and schemas. The command branch of `Pending` carries the existing key, `turnId`, `text`, `kind: "command"` and `CommandView`. Other branches retain `decisions`. Add `CommandSelection` to `Decision`. Export `CommandApproval({request, enabled, submit}: {request: Extract<Pending,{kind:"command"}>, enabled: boolean, submit: (choice: CommandSelection) => void}): React.JSX.Element`. Keep `RequestProps.onAnswer(key: RequestKey, decision: Decision): Promise<void>`. Use `.js` suffixes in NodeNext imports and keep browser-only components out of shared modules.

- [ ] **1. Reproduce the handler failure before editing routing.** Use the existing `ask`, `key`, `post` and spy setup in `requests.test.ts`.

```ts
it.each([0, 1, 2])("returns only native pwd choice %i once", async index => {
  ask("item/commandExecution/requestApproval", { ...common, ...pwdScope })
  expect(rpc.replyError).not.toHaveBeenCalled()
  expect(app.requests.pending()).toHaveLength(1)
  const k = key()
  const pick = { action: "command", index, ...(index === 1 && { confirmed: true }) }
  expect(await post(pick, k)).toBe(200)
  expect(await post(pick, k)).toBe(409)
  expect(rpc.reply.mock.calls).toEqual([[1, { decision: pwdScope.availableDecisions[index] }]])
})
```

- [ ] **2. Run** `npm test -- tests/server/requests.test.ts -t "returns only native pwd"`. Expect the old handler's unexpected `-32601` before an answer.
- [ ] **3. Add tampering and UI tests.** For `"keeps the offer pending after forged answers"` use `expect(await post(bad,k)).toBe(400)` and `expect(rpc.reply).not.toHaveBeenCalled()` for raw accept, old network/execpolicy payloads, edited scope, values, missing confirmation, confirmation on simple actions, false flags, negative, fractional and out-of-range positions. Then submit a valid selection. Migrate the current network and reused-ID tests to explicit lists, keeping typed ID, file, stale token and exact response assertions. Assert `expect(rpc.reply.mock.calls[0][1]).toEqual({decision:{applyNetworkPolicyAmendment:{network_policy_amendment:{host:"packages.example.test",action:"deny"}}}})` when selecting offered index 0 from Task 1’s reversed example.
- [ ] **4. Replace the old proposal-index UI test.** Render an independent display fixture using `base`, `key` and `click` in `conversation.test.tsx`. For `"reviews a rule without reserving or sending"` use these assertions.

```tsx
expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual([
  "Allow once", "Allow and save a rule for commands starting with “pwd”", "Cancel and stop this turn"
])
click("Allow and save a rule for commands starting with “pwd”")
expect(screen.getByRole("button", { name: "Back" })).toHaveFocus()
expect(submit).not.toHaveBeenCalled()
click("Allow and save")
expect(submit).toHaveBeenCalledWith(key, { action: "command", index: 1, confirmed: true })
```

Use a standalone `RequestForm` for that assertion. In `"drops review when sync is lost or a fresh snapshot replaces the same token"` rerender `Conversation` offline, then connected with cloned pending data. Also rerender directly with a fresh object and the same token. Assert `expect(screen.queryByRole("button",{name:"Back"})).toBeNull()` and zero submissions. Cover Escape, Back, double click, token swap, unmount, a concurrent resolution, session/decline/cancel, both network rules, literal HTML/control characters, permissions and `409` refresh. Keep existing MCP, file summary and permission tests.
- [ ] **5. Run** `npm test -- tests/web/conversation.test.tsx tests/server/requests.test.ts`. Expect missing ordered buttons and a failing native selection round trip.
- [ ] **6. Switch the command contract.** Split command from the generic `decisions` base and remove obsolete browser network and execpolicy actions. In `requests.ts` bind `Extract<ParsedCommand,{ok:true}>` to the private command entry, publish only the display fields and key, and use `response(entry: Entry, decision: Decision): unknown` to validate branch, position and exact confirmation presence. Resolve to `{decision: choices[index]}`. Reject command selections on every other family. Keep the original generic unsupported event for attributable failures until Task 5. Before publishing, verify registration and directory availability via `app.projects.list()` and current work ownership. Never use a path supplied by a browser to establish membership. Preserve MCP and typed input validation.
- [ ] **7. Render the card.** Delegate the command branch in `Prompt` to `CommandApproval` with the existing busy, delivery and answer handling. Render the supplied reason, literal command, cwd, environment, network context and full permissions before choices. Use inert text, visible escaping for control and bidi formatting characters, wrapping and explicit JSON argument boundaries. Preserve the spec’s simple button labels and session explanation. For each policy option expand only its own review, show exact rule and consequence, focus **Back**, handle Escape locally and label network confirmation **Save allow rule** or **Save deny rule**. Type all buttons as buttons. Explain file session scope next to the matching file summary and grant root.
- [ ] **8. Guard review state.** Pass connection readiness from `Conversation` as `RequestProps.enabled?: boolean` (default true). Store the reviewed pending object and index together. Clear on disable, submit, replacement or exit. Require current object identity and readiness even before effects run. Preserve unrelated deltas, drafts and form state. For conflicts say “Request expired or already answered.” Update previous stale-answer assertions. On uncertainty keep disabled until a fresh snapshot and require new review. Never equate an answer with execution success.
- [ ] **9. Verify** `npm test -- tests/server/command-approval.test.ts tests/server/requests.test.ts tests/web/conversation.test.tsx`. Expect all green.
- [ ] **10. Commit** `git add src/shared/events.ts src/server/codex/requests.ts src/web/{CommandApproval.tsx,RequestForm.tsx,Conversation.tsx,theme.css} tests/server/requests.test.ts tests/web/conversation.test.tsx` then `git commit -m "Bind inline approvals to native choices and confirm persistent rules"`.

### Task 3: Bind approvals to a confirmed start and recheck ownership

**Files:** Modify `src/server/codex/turns.ts`, `src/server/codex/requests.ts`, `src/server/routes.ts` and `tests/server/requests.test.ts`.

**Interfaces:** Consume `app.turns.target(threadId)`, `app.projects.requireProject(projectId)` and Task 2’s private entries. Add `app.turns.approvalStart(threadId: string): { startId: string, confirmedTurnId?: string } | undefined` and `app.requests.confirmStart(rpc: Rpc, threadId: string, startId: string, turnId: string): void`. Expose `app.requests.assertPending(key: RequestKey): void` for a 409 precheck and reuse it inside synchronous `app.requests.answer(key: RequestKey, decision: Decision): void`.

- [ ] **1. Test actual turn ownership.** Reuse the early-prompt test’s restored turn spies, fake `thread/start` and a deferred `turn/start`. Keep the existing turnless MCP test separate. In `"holds approvals only during the matching start"` exercise command, file and permission requests before dispatch, while awaiting the reply and after confirmation by notification alone or response alone. Assert the following while the start promise is held.

```ts
ask("item/commandExecution/requestApproval", { ...common, ...pwdScope })
expect(app.requests.pending()).toEqual([])
expect(rpc.reply).not.toHaveBeenCalled()
emit({kind:"notification", method:"turn/started",
  params:{threadId, turn:{id:"turn",status:"inProgress",items:[]}}})
expect(app.requests.pending()).toHaveLength(1)
```

- [ ] **2. Pin terminal races.** In `"never resurrects a held approval"` separately resolve, complete, mismatch, fail start, exit and advance fake time `await vi.advanceTimersByTimeAsync(15_000)` before releasing the deferred response. Assert `expect(app.requests.pending()).toEqual([])` after it settles. Only still-open invalid contexts receive a single `-32602`. No timer reply after native cleanup. In `"expires while membership is being checked"` hold `requireProject` during a POST, resolve the request, then release the check. Assert `expect(await status).toBe(409)` and `expect(rpc.reply).not.toHaveBeenCalled()`. Also revoke the session during verification and expect 401. Use fresh requests per case.
- [ ] **3. Run** `npm test -- tests/server/requests.test.ts`. Expect premature pending state and no membership recheck.
- [ ] **4. Implement start ownership in `turns.ts`.** Store `startId = opId` on the current work only at dispatch immediately before `rpc.call("turn/start", …)`. Confirm once from that child’s matching in-progress `turn/started` or in-progress response. Keep this identity separate from normal steer/stop state. Suppress promotion after early completion. Conflicting evidence invalidates approval eligibility and releases matching controls. Do not change submission receipts or observer registration order.
- [ ] **5. Implement holding in `requests.ts`.** Track held entries separately from publishable entries, within the transport’s 256 outstanding limit. Include held entries in busy checks, resolution, release and exit. On confirmation promote only matching start and turn once. Cancel timers on every exit path. Use 15 seconds only for unconfirmed starts, never for a pending owner decision. Send a fixed context error and warning on timeout or mismatched open request. Ignore obsolete children. Preserve ordinary question and MCP handling. Use the generic rejection path until Task 5 provides typed warnings. Update request test setup to stub `approvalStart` for isolated active cases and restore it for actual starts.
- [ ] **6. Guard POST in `routes.ts`.** Check the pending key before awaiting directory verification, then check session validity and call synchronous `answer`. Revalidate exact token, typed RPC ID, generation, project, thread and confirmed turn on consumption. Treat a mismatched project as stale, including in the existing cross-project test. Preserve first-writer wins, consume before reply, publish removal even on write failure and return 503 for uncertainty.
- [ ] **7. Verify** `npm test -- tests/server/requests.test.ts tests/server/turns.test.ts tests/server/live.test.ts`. Expect all green, including early MCP and terminal state tests.
- [ ] **8. Commit** `git add src/server/codex/{turns,requests}.ts src/server/routes.ts tests/server/requests.test.ts` then `git commit -m "Gate approvals on confirmed turns and recheck ownership at answer time"`.

### Task 4: Prevent ambiguous native ID reuse

**Files:** Create `src/server/codex/approval-ids.ts`. Modify `src/server/codex/requests.ts` and `tests/server/requests.test.ts`.

**Interfaces:** Use one `createApprovalIds(limit = 1024)` per child. `claim(threadId: string, id: string | number): "ok" | "ambiguousId" | "trackingFull"` reserves a new identity or returns a specific refusal. `resolve(threadId: string, id: string | number): void` releases only unambiguous reservations. Task 3’s pending and held maps still own entries.

- [ ] **1. Add `"quarantines premature reuse without expiring a string sibling"`.** Use valid command scopes from Task 1 and the same item with distinct callback IDs. Start numeric and string IDs. Consume numeric 1, immediately reuse it, deliver its late resolution and try reuse again.

```ts
expect(rpc.replyError.mock.calls.map(([id,code]) => [id,code])).toEqual([[1,-32602],[1,-32602]])
expect(app.requests.pending().map(p => p.requestId)).toEqual(["1"])
expect(await post({action:"command",index:0},key("1"))).toBe(200)
```

Also test clean resolution before reuse, a retired turn without resolution, a failed write, a different thread and child replacement. In `"never evicts unresolved identities to admit another"` assert `expect(ids.claim("a",2)).toBe("trackingFull")` with limit one and an unresolved 1. After capacity overflow reject unverifiable reuse for the rest of that generation. Existing pending answers and other chat work stay available.
- [ ] **2. Run** `npm test -- tests/server/requests.test.ts -t "quarantines premature reuse"`. Expect a replacement prompt or lost sibling protection.
- [ ] **3. Implement tracking.** Key by the exact tuple including ID type. Reserve before admitting an attributable approval, including one held or locally rejected. Local consumption, retirement and write failure do not release its reservation. An early collision permanently quarantines the tuple. Ignore delayed resolution of quarantined IDs. If a new identity cannot be tracked, stop admitting new approvals for this child and issue a fixed warning. Keep existing controls valid. Drop tracking on exit. Never alter the existing duplicate-outstanding transport guard, attach a late resolution to a different thread or restart Codex.
- [ ] **4. Verify** `npm test -- tests/server/requests.test.ts tests/server/live.test.ts tests/server/transport.test.ts`. Expect clean reuse with a fresh token and all existing transport tests green.
- [ ] **5. Commit** `git add src/server/codex/{approval-ids,requests}.ts tests/server/requests.test.ts` then `git commit -m "Reject ambiguous approval IDs until native resolution is safe"`.

### Task 5: Synchronize sanitized notices and explicit dismissal

**Files:** Create `src/shared/notices.ts` and `tests/server/notices.test.ts`. Modify `src/shared/events.ts`, `src/server/codex/requests.ts`, `src/server/live.ts`, `src/server/routes.ts`, `src/web/Conversation.tsx`, `tests/server/{requests,live}.test.ts` and `tests/web/conversation.test.tsx`.

**Interfaces:** Use `Notice = { id: string, target: Target | null, turnId: string | null, reason: NoticeReason, count: number, dismissed: boolean }`. Export strict `noticeSchema`, `dismissSchema` for `{id: UUID, target: Target | null}`, `noticeText(n: Notice): string` and `appendNotice(rows: Notice[], incoming: Notice, summaryId: string): Notice[]`. Use Task 1’s problem codes plus `invalidContext`, `ambiguousId`, `trackingFull`, `unsupportedRequest`, `unassigned`, `uncertain` and `overflow`. Define the codes in shared types without importing server code. Add `app.live.dismiss(input: z.infer<typeof dismissSchema>): void`.

- [ ] **1. Test deterministic reduction.** Generate 66 distinct notices with fixed UUIDs. In `"rotates overflow identity and keeps recent failures"` reduce 65 additions, capture the oldest summary and add the last one. Check the same envelope sequence against two independent snapshots.

```ts
expect(rows).toHaveLength(64)
expect(rows[0]).toMatchObject({reason:"overflow",count:3,target:null,dismissed:false})
expect(rows[0].id).not.toBe(previousSummary.id)
expect(rows.at(-1)).toEqual(incoming)
```

In `"evicts dismissed explanations before outstanding ones"` assert `expect(rows.some(n => n.id === dismissedId)).toBe(false)` even if it was newer. Check project removal, summary retention, replay during slow snapshots and child change versus new service state.
- [ ] **2. Test the service contract.** In `live.test.ts` name the case `"dismisses exactly one retained warning across sessions"`. Use `submit`, `emit`, `snapshot` and two `connect` clients. Send a missing-list command with private sentinel text, complete the turn, take `initial = await snapshot()` and POST the same dismissal from two authenticated sessions using separate `session()` headers. Assert the following using a local `dismiss` helper that returns HTTP status.

```ts
expect(JSON.stringify(initial.notices)).not.toContain("private-sentinel")
expect(await Promise.all([dismiss(firstHeaders),dismiss(secondHeaders)])).toEqual([204,204])
expect((await snapshot()).notices).toEqual([{...initial.notices[0],dismissed:true}])
expect((await snapshot()).unread).toEqual(initial.unread)
```

Assert one dismissal event, no native answer, no automatic dismissal on read and no action on a stale overflow ID. Test missing auth 401, wrong origin/CSRF 403, malformed body 400, incorrect target or expired ID 409. In `requests.test.ts` assert one error, no pending entry and exact fixed category per rejected case, including legacy approvals without a safe target. Spy on diagnostic output for sensitive values. Test a thrown error write produces uncertainty. Preserve the explicit unsupported MCP cancellation.
- [ ] **3. Run** `npm test -- tests/server/live.test.ts -t "dismiss"`. Expect missing notice identity or endpoint.
- [ ] **4. Implement wire and reduction.** Keep `type:"unsupported"` with `notice` and a server-generated `summaryId`. Add `{type:"noticeDismissed",id:string}`. Replace positional `requestEventSchema.options[2]` with `noticeSchema` in snapshots. Generate IDs once on the server, never in reducers. Keep oldest-first order. At 65, evict the oldest dismissed row if possible. Otherwise combine the two oldest into a targetless summary with the supplied fresh ID and summed count. Filter scoped notices on removal and retain service notices. Dismiss only the named row immutably. Keep unrelated pending, unread and turn state unchanged.
- [ ] **5. Classify requests.** Carry Task 1’s reasons and Tasks 3–4’s failures to fixed codes. Use `-32601` for incompatible requests and `-32602` for invalid context, timeout, tracking capacity or ambiguous IDs. Attempt a single error reply, release transport bookkeeping on failure and use `uncertain` if delivery fails. Bind details only to verified targets and matching turns. Use targetless generic wording for unassignable approvals. Never echo parameters, trace, exceptions or raw IDs. Keep existing unrelated request behavior. Adapt current inline rendering and tests from `n.key/message` to safe target matching and `noticeText` in this commit.
- [ ] **6. Implement `POST /api/notices/dismiss`.** Reuse authentication and mutation hooks. Validate exact body, current registration for scoped notices and exact stored target, including null for service notices. No active turn or available Codex child is required. Check identity and publish synchronously via `live.publish`. Already dismissed returns 204 without another event. Unknown or replaced IDs return 409. Use `app.projects.list()` to verify registration even for an unavailable directory. No persistence writes or native call.
- [ ] **7. Verify** `npm test -- tests/server/notices.test.ts tests/server/requests.test.ts tests/server/live.test.ts tests/web/conversation.test.tsx`. Expect identical live and replayed notice state and bounded counts.
- [ ] **8. Commit** `git add src/shared/{events,notices}.ts src/server/codex/requests.ts src/server/{live,routes}.ts src/web/Conversation.tsx tests/server/{notices,requests,live}.test.ts tests/web/conversation.test.tsx` then `git commit -m "Synchronize bounded compatibility warnings and owner dismissal"`.

### Task 6: Make warnings discoverable on desktop and phone

**Files:** Create `src/web/ApprovalWarnings.tsx`. Modify `src/web/App.tsx`, `src/web/Conversation.tsx`, `src/web/Navigation.tsx`, `src/web/theme.css`, `tests/web/conversation.test.tsx` and `tests/web/navigation.test.tsx`.

**Interfaces:** Consume `Notice`, `noticeText`, `sameTarget`, `request` and `Workspace.refresh`. Export `WarningBanner({notices,workspace}: {notices: Notice[],workspace: Workspace})`, `WarningDetail({notice,workspace}: {notice: Notice,workspace: Workspace})` and `WarningMark({active}: {active: boolean})` returning `React.JSX.Element | null`. Supply `notices: Notice[]` to `SidebarToggle`. No new subscription.

- [ ] **1. Test placement and action.** In `conversation.test.tsx` render two failures on different turns, one outside the page, with the reader scrolled up. For `"jumps only on request and reanchors an older warning"` stub `scrollIntoView` and assert `expect(scroll).not.toHaveBeenCalled()` after arrival, `click("See details")`, `expect(scroll).toHaveBeenCalledOnce()` and focus on the oldest outstanding detail. Page in its turn, assert the detail appears once inside the correct section. Dismiss, replay the event and assert inline text stays while the banner targets the second failure. Verify zero answer POSTs and no change to the read marker.
- [ ] **2. Test off-page attention.** In `navigation.test.tsx` use the existing `data`, `mobile`, `handle` and mock sockets. Give a project an undismissed off-page notice, a waiting row and unread completion. Name the test `"keeps off-page approval attention independent of waiting and unread"`. Assert `expect(await screen.findByRole("img",{name:"Approval unavailable"})).toBeVisible()` on the closed phone toggle. Cover collapsed and expanded groups, sidebar hidden on desktop, matching row after paging, independent waiting attention, service warnings with no target and a lost dismissal response. Inspect the captured request.

```ts
expect(requests.filter(r => r.url === "/api/notices/dismiss")).toEqual([
  {url:"/api/notices/dismiss",method:"POST",body:{id:notice.id,target},csrf:"secret"}
])
expect(requests.some(r => r.url === "/api/answers")).toBe(false)
```

- [ ] **3. Run** `npm test -- tests/web/conversation.test.tsx tests/web/navigation.test.tsx`. Expect missing navigation attention, banner or buttons.
- [ ] **4. Implement the warning components.** Use **Approval unavailable**, a count for multiple warnings, **See details** and **Dismiss warning**. Reuse fixed text including the spec’s missing-list example. Only a deliberate jump focuses and scrolls the detail. Use a notice-keyed target separate from the URL. POST once, disable while offline or sending, wait for authoritative state and refresh on uncertain delivery or stale ID. Never dismiss optimistically or automatically resend. Dismissal leaves readable detail without an active button.
- [ ] **5. Wire existing surfaces.** Place the scoped banner above the transcript scroll area. Render explanations by matching turn, with an immediate fallback outside sections for unloaded turns. Preserve the reader’s anchor on insertions above it and remove notice-only changes from automatic bottom-follow behavior. Place service-level notices in the authenticated workspace independently of selection. Show a separate amber named mark on affected rows, folded projects and the closed sidebar/drawer control. Keep an expanded project’s indicator when matching rows are off-page. Maintain existing accessible control names and drawer focus. Use current theme variables and wrap long text on touch layouts.
- [ ] **6. Verify** `npm test -- tests/web/conversation.test.tsx tests/web/navigation.test.tsx tests/web/composer.test.tsx tests/web/images.test.tsx`. Expect preserved focus, scroll, drafts and files with synchronized attention.
- [ ] **7. Commit** `git add src/web/{ApprovalWarnings.tsx,App.tsx,Conversation.tsx,Navigation.tsx,theme.css} tests/web/{conversation,navigation}.test.tsx` then `git commit -m "Surface and dismiss approval warnings across devices"`.

### Task 7: Exercise the complete approval workflow in two browsers

**Files:** Modify `tests/fixtures/fake-codex.mjs` and `tests/e2e/continuity.spec.ts`. Consume `tests/fixtures/approval.ts`.

**Interfaces:** Reuse `device`, `start`, `select`, `fixture.offline`, `fixture.app.runtime.current` and `fixture/status`. Add fake-only `fixture/approval` with `{threadId:string, scope:Record<string,unknown>}`, returning `true` after emitting a native-shaped command request. Keep the fixture standalone because the harness copies its executable into a disposable directory. Pass scope from the TypeScript test over the fixture RPC. No production route.

- [ ] **1. Write browser tests first.** For `"command approval survives every browser closing"` start “Review backup” in Gateway at width 1190, record the thread ID and close its context. Emit the request while disconnected. Reopen the same thread at widths 389 and 1190. Scope locators to the approval group. Assert exactly the three labels in Task 2 on both devices. In one case leave laptop confirmation open, answer once on the phone and verify the laptop's confirmation disappears. In another confirm the prefix rule from the phone and compare the entire callback object. Exercise cancellation separately.

```ts
await expect(group.getByRole("button")).toHaveCount(3)
await group.getByRole("button", { name: /save a rule/ }).click()
await expect(group.getByRole("button", { name: "Back" })).toBeFocused()
expect(await child.call("fixture/status", {})).toMatchObject({receivedDecisions:[]})
```

- [ ] **2. Add `"command approval races and lost acknowledgements"`.** Parameterize `answerFromTwoDevices(pages: Page[], name = "Accept"): Promise<number[]>` and pass **Allow once** for commands, keeping the MCP default. On a fresh request expect `expect(statuses.sort()).toEqual([200,409])` and `expect(await child.call("fixture/status",{})).toMatchObject({receivedDecisions:[{decision:"accept"}]})`. In independent cases drop before forwarding and after `route.fetch()`. Verify manual recovery only for the same pending token, new confirmation for a rule and no second native reply. Disconnect during review, reconnect and assert no automatic choice. Include Enter in the composer, a long scope, both themes, keyboard and touch, and `expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)`.
- [ ] **3. Add `"command approval warning survives completion and dismissal reaches another device"`.** Omit the list, complete quickly and open on phone after reconnect. On the phone, assert `await expect(page.getByRole("button",{name:"See details"})).toBeVisible()`, no approval actions and one `-32601`. Dismiss on the laptop, verify the phone banner clears and the inline reason remains after reload. With an open command in a separate case, call `fixture.restartAfterLostReceipt()` only on the disposable fixture. Verify its targetless snapshot has no notices or active controls and the old key gets 409. Never restart the installed service.
- [ ] **4. Run** `npm run build && npm run test:e2e -- tests/e2e/continuity.spec.ts -g "command approval"`. Use a bounded test-side timeout for the missing fake method. Expect no emitted approval before adding the fixture branch. This verifies the new harness requirement. Task 2 supplies the product regression.
- [ ] **5. Extend the fake child.** Validate the existing test-only mode and current synthetic turn, assign unique string callback IDs and map each to its thread separately from MCP consent. Send `item/commandExecution/requestApproval` with optional trace. Record exactly what arrived in `receivedDecisions`, emit `serverRequest/resolved` and settle the matching turn. Model completed turns even on compatibility errors. Preserve existing status and consent tests. Use the existing offline proxy and response interception instead of sleeps.
- [ ] **6. Verify** `npm run build && npm run test:e2e -- tests/e2e/continuity.spec.ts`. Expect all cases green under both `chromium` and `mobile-webkit`. Record any implementation defect with a focused failing test in its owning module before repairing it.
- [ ] **7. Commit** `git add tests/fixtures/fake-codex.mjs tests/e2e/continuity.spec.ts` then `git commit -m "Exercise native command decisions and warning recovery across devices"`.

### Task 8: Align release identity and verify the patch

**Files:** Modify `package.json`, `package-lock.json`, `src/server/codex/protocol.ts`, `tests/server/transport.test.ts` and `docs/operations.md`.

**Interfaces:** Preserve `clientInfo` name and title. Keep `initialize` limited to the existing client information. No new runtime package reads.

- [ ] **1. Test `"identifies package, root lock entry and App Server client as 0.1.1"`** using `readFileSync` and `JSON.parse` in the transport test.

```ts
expect([pkg.version, lock.version, lock.packages[""].version, clientInfo.version])
  .toEqual(["0.1.1","0.1.1","0.1.1","0.1.1"])
```

- [ ] **2. Run** `npm test -- tests/server/transport.test.ts -t "identifies package"`. Expect four current `1.0.0` values.
- [ ] **3. Update exactly those four values.** Verify no dependency or integrity changes. Document the 0.1.0 naming correction, 0.172.0 compatibility boundary, explicit-list requirement, unsupported terminal input, warning lifetime, stale-browser refresh after upgrades and uncertain-answer recovery. No policy workaround or live retry. Add a disposable staging check to the existing consent checks for desktop-to-phone command review using the three-choice example. Use a synthetic child for successful approvals and policy writes. Never execute a real elevated command as an automated check.
- [ ] **4. Run** `npm test -- tests/server/transport.test.ts`. Expect the version assertion and all initialization, malformed frame, shutdown and redaction cases green.
- [ ] **5. Run the full release checks in order.** Stop on a failure, isolate it and rerun affected checks after the repair. Rebuild before repeating Playwright.

```sh
npm run check
npm test
npm run build
npm run test:e2e
git diff --check
```

Expected results are both TypeScript passes, zero failing Vitest tests, a successful web and server build, both Playwright projects green and no whitespace errors. Check the original 228 unit/integration and 12 browser cases for lost coverage, allowing for explicitly migrated fixtures. Record actual totals, target CLI and Node versions, red/green evidence and any unavailable checks. Do not treat the investigation baseline as patch verification.
- [ ] **6. Commit** `git add package.json package-lock.json src/server/codex/protocol.ts tests/server/transport.test.ts docs/operations.md` then `git commit -m "Identify Codex Web UI 0.1.1 and document approval recovery"`. Review `git diff --check dbda01e..HEAD` and `git status --short`. Report unexpected files without discarding them.
- [ ] **7. Report readiness separately from deployment.** Map test evidence to the six acceptance rows in the spec. Record the [manual release checks](../../operations.md#manual-release-checks) as outstanding until verified on authorized staging. Leave tagging, push, rollout, service restart and live operator actions outside this plan.
