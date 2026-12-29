# AS1 · Can a web restart preserve work?

**No-go for AS2 on the current evidence. Keep stdio.** A surviving Codex 0.172.0 process completed all eight Unix-socket cases on the original turn. A replacement client could even answer one outstanding question. But a fresh web application lost the verified worker relationship and pending control in the delegated fixture. We have no demonstration of safely rebuilding them or distinguishing an already delivered approval from one still awaiting a reply across that boundary. A duplicate privileged action is too costly to infer safety from a successful stream.

2026-12-29 · Linux · checkout `69cf1898664a0c73dc740007645713d5192b2b8f` · Web UI 0.4.0 · SQLite schema 9 · Node 24.24.0 · npm 11.21.3 · ws 8.23.4. Research only. No account, production service, existing daemon, operator database or session files used.

## What survives each failure

| Boundary | Ownership and consequence |
| --- | --- |
| All browsers close | Fastify keeps its native connection, thread subscriptions, requests and agent tracking. Browser WebSockets disappear. [Live state](../../src/server/live.ts) can supply a snapshot plus bounded replay within one generation (512 events or 4 MiB). SQLite retains unread completion markers. |
| Web process exits | [Shutdown](../../src/server/main.ts) closes Fastify. Its [runtime](../../src/server/codex/transport.ts) terminates the owned stdio child with SIGTERM and escalates after 2 seconds. Abrupt loss breaks the pipes. A separately managed Unix listener can outlive the client. A new web process loses the replay buffer, partials, active work map and subscription knowledge in either case. It needs a new generation and authoritative reads plus resubscription. |
| App Server exits | Codex owns execution, native pending calls and durable history. Its live work and subscriptions cannot be assumed to survive. The current runtime invalidates RPCs and retries with a new child. [Turns](../../src/server/codex/turns.ts) clears active ownership. A surviving web process may show unknown work until history resolves it. |
| Host reboots | Both processes and every connection disappear. Expect only committed SQLite and Codex history on persistent storage. Recheck history and uncertain operations. No reboot tested, no execution guarantee. |

[Operations](../../src/server/operations.ts) reserves a send or steer by operation ID in SQLite before dispatch. Restart converts pending rows to uncertain. Matching native user `clientId` can confirm acceptance on review. Absence from a page proves nothing. Preserve the deduplication record and never resend automatically. [Requests](../../src/server/codex/requests.ts) instead holds callbacks in memory, checks generation, typed ID, token, project and thread, removes the offer before writing and reports uncertain writes. There is no equivalent durable answer receipt. [Agents](../../src/server/codex/agents.ts) also needs observed spawn and turn links, verified registration, cwd, session, ancestry and fresh worker tokens. Parent history alone cannot authorize an answer or Stop.

## Direct observations with a synthetic provider

CLI help advertised default `stdio://`, `unix://`, `unix://PATH`, `ws://IP:PORT` and `off`. We used an explicit Unix path with WebSocket framing. The generated default schemas expose `thread/loaded/list`, `thread/read` with `includeTurns`, `thread/resume`, `thread/unsubscribe`, `turn/steer` with required `expectedTurnId`, and `serverRequest/resolved` with thread and request IDs. Neither the resume response nor the client method list provided a pending-request inventory or a replay cursor for live deltas. A client message ID supports correlation. No idempotent retry guarantee was established.

The [probe](app-server-lifecycle.cjs) supervises the real CLI independently of clients A and B. Its loopback Responses fixture holds a stream open or issues a synthetic question. Each case uses a new private home and directory. A starts one thread and one turn. After the fault, B initializes, reads the known thread, resumes it, observes callbacks, then reads again after release. For stdio B uses a new process with the same disposable home. Unix B connects to the same process. No browser, Fastify restart or system service manager is simulated by these socket calls.

There were five fault modes per row. Unix close handshake and forced socket destruction agreed. Stdio SIGTERM plus EOF and EOF alone agreed. A separate SIGKILL of the disposable stdio upstream also gave the stdio result in every row. Each cell reports **one run per mode**. All 20 returned the original turn ID and matched the original user message by client ID. Every run sent one start and no retries.

| Fault point | Unix, both modes | Stdio, both modes and upstream kill |
| --- | --- | --- |
| Streaming after `alpha ` | Read and resume showed in-progress with only the user item. B saw only `omega` live, one matching completion, then full `alpha omega` in history. | Interrupted, user item only, no further delta or completion. |
| One acknowledged steer, second provider stream held | Same active turn, two user items, one steer, suffix only, one completion and full final text. | Both user items persisted on the interrupted turn. One steer, no final text. |
| Outstanding `request_user_input` | Zero questions through initial read. One after resume with A’s request ID and matching thread and turn. B answered once, saw both fragments and one completion. | Interrupted, no question or valid answer offered to B, zero replies. |
| Discard start RPC response at A, wait for first delta | Same as streaming. One matching user item recovered without resending. | Same as interrupted stream. Acceptance was visible despite missing acknowledgement. |

Zero steers outside the steer row and zero replies outside the Unix question cases. Provider calls were one per stream or lost response, two per steer, and one per question plus one after a successful answer. Calls to the model are distinct from user actions. B knew the thread ID. The lost response case does not cover losing the first thread ID. Neither Stop nor a fresh steer from B was exercised. Missing prefixes make appending new deltas to an empty transcript unsafe. Reconcile from authoritative items and mark incomplete output until then.

## Web fixtures and their limits

- Five focused server suites passed **264 tests**. Coverage includes one start and zero steers on a repeated uncertain first send, receipt recovery after rebuilding the app, stale Stop and Steer rejection, request ID reuse, generation changes and worker verification. An uncertain worker answer yielded 503 then 409 with one attempted native reply.
- Build succeeded. [Continuity](../../tests/e2e/continuity.spec.ts) passed **28 tests** across Chromium and mobile WebKit. Closing all clients preserved work. Two simultaneous answers yielded 200 and 409 with one decision. Dropping the approval POST gave zero decisions before manual confirmation. Dropping its HTTP acknowledgement gave one decision without retry. Restarting the fake child expired old controls. These are browser and fixture boundaries.
- Two additional disposable Fastify cases passed. A synthetic parent `turn` and child `worker-turn` had a verified pending command. With the old app closed first or its state simply abandoned, a fresh app on the same database showed no activity or pending request. A second client presenting the old control got 409 and neither RPC received a reply. Parent and worker events were injected, with zero native starts. This tests loss of web memory without replay, not actual native worker survival or an OS crash.

## Reproduce

Use a disposable checkout of the tested revision with these research files copied in, Node 24, the target CLI on PATH and README Playwright prerequisites. Run `npm ci` in a fresh checkout. The investigation used a temporary Git export and a copy of the checkout’s installed dependencies. Keep any host-specific browser environment confined to the browser subshell.

```bash
node -v && npm -v && codex --version
codex app-server --help
codex app-server generate-json-schema --help
lab=$(mktemp -d)
( cd "$lab" && env -i PATH="$PATH" HOME="$lab" CODEX_HOME="$lab" \
    codex app-server generate-json-schema --out schema )
grep -E '"(thread|turn|serverRequest)/' "$lab/schema/ClientRequest.json"
ls "$lab/schema/v2/"{ThreadReadParams,ThreadResumeResponse,TurnSteerParams,ServerRequestResolvedNotification}.json
node docs/research/app-server-lifecycle.cjs > "$lab/results.jsonl"
wc -l "$lab/results.jsonl"   # 20
npm test -- tests/server/{agents,turns,transport,requests,live}.test.ts
npm run build && ( npm run test:e2e -- continuity.spec.ts --workers=1 )
```

Compare each JSON line to the matrix. `same` compares turn IDs, `matched` compares client IDs, `completed` compares terminal IDs. `preResume` counts questions through the read. The probe waits 400 ms before B, 400 ms after resume and 1 s after release. Delayed events outside the window remain possible. Inspect failures before drawing conclusions. Remove the disposable lab after review.

For the two worker cases, in that disposable checkout run `cp tests/server/{requests,as1}.test.ts`, append the following to `tests/server/as1.test.ts`, then run `npm test -- tests/server/as1.test.ts -t 'AS1 worker'`.

```ts
it.each(["close", "loss"])("AS1 worker %s", async mode => {
  workers("first")
  ask(command, { ...pwd, ...delegated("first") })
  await settle()
  const old = key(), token = app.requests.pending()[0].source!.agentToken
  const previous = app, original = rpc
  if (mode === "close") await previous.close()
  try {
    rpc = child("replacement")
    app = buildApp(readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") }), db)
    vi.spyOn(app.runtime, "current", "get").mockReturnValue(rpc)
    expect(app.agents.activity()).toEqual([])
    expect(app.requests.pending()).toEqual([])
    expect(await answerWorker(old, approve, token)).toBe(409)
    expect(original.reply).not.toHaveBeenCalled()
    expect(rpc.reply).not.toHaveBeenCalled()
  } finally {
    if (mode === "loss") await previous.close()
  }
})
```

## Boundary, fallback and decision gate

Use an owner-only runtime directory (0700), restrictive umask (0077) and explicit socket path. Treat socket access as authority to act as the operator. Verify owner, permissions and isolation from other users before any staging use. Never proxy the listener to browsers. Keep authenticated web sessions, origin and project checks, generation fences and sequential CLI ownership. Keep credentials, paths, prompts and native frames out of logs, URLs and offline caches. The fixture’s loopback HTTP endpoint serves synthetic model data only.

For now drain work before planned web restarts and retain stdio. After unexpected loss, inspect history and receipts, expire stale controls and require explicit review of ambiguity. Never start a competing child to compensate for an unavailable independent server.

**Reopen AS1 before AS2** only with separately authorized staging evidence. Use an isolated user, state, project, upstream and independent supervisor. Start with synthetic traffic. If account-backed behavior is needed, obtain separate approval for a staging account and cost. Never attach to a live operator thread.

1. Repeat the matrix with actual web SIGTERM and SIGKILL, including completion while disconnected, loss before the thread ID is saved, and a second client with no retained IDs. Verify discovery, subscription restoration, exact turn and final output, and a fresh matching steer and Stop. Reject stale controls.
2. Hold a benign command approval and a delegated worker question across each fault. Verify the complete parent and worker chain, current project and session before displaying new controls. Race two devices. Cut the connection before and after the answer write and before resolution. Count starts, steers, replies and synthetic side effects independently. Require one accepted action at most, one effect for a confirmed approval, zero automatic retries and visible uncertainty otherwise.
3. Repeat with upstream loss and isolated host restart. Require safe interruption and recovery of committed evidence, with no competing owner. Record CLI version and sanitized counts. Until repeatable recovery and duplicate prevention are shown, AS2 stays blocked. VO1 is next eligible.
