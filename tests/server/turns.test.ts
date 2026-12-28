import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { createPredictions } from "../../src/server/codex/predictions.js"
import { HistoryError } from "../../src/server/codex/history.js"
import { Runtime, type Rpc, type Frame } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

const origin = "https://example.test"
let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let headers: Record<string, string>
let projectId: string
let calls: [string, Record<string, string>][]
let failure: "lost" | "reject" | "early" | null
let nativeTurns: object[]
let emit: (frame: Frame) => void
const count = (name: string) => calls.filter(([m]) => m === name).length
const post = (payload: object, url = "/api/turns") => app.inject({ method: "POST", url, headers, payload })
const send = (threadId?: string) => ({ projectId, threadId, opId: randomUUID(), text: "private message" })
const lookup = (opId: string) => app.inject({ url: "/api/operations/" + opId, headers })

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-turns-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  calls = []
  nativeTurns = []
  failure = null
  const rpc: Rpc = {
    generation: "test",
    async call(method, params) {
      const p = params as Record<string, string>
      calls.push([method, p])
      const id = p.threadId ?? "created"
      const thread = { id, source: "appServer", cwd: root, updatedAt: 1, ephemeral: false, status: { type: "idle" }, preview: "" }
      if (method === "thread/list") return { data: p.includedThreadIds ? [{ ...thread, id: p.includedThreadIds[0] }] : [] }
      if (method === "thread/turns/list") return { data: nativeTurns }
      if (method === "thread/unsubscribe") return { status: "unsubscribed" }
      if (method.startsWith("thread/")) return { thread }
      if (method === "turn/start") {
        if (failure === "lost") throw Object.assign(new Error(), { uncertain: true })
        if (failure === "reject") throw Object.assign(new Error(), { code: -32602 })
        const turn = { id: "turn-" + id, status: "inProgress" }
        if (failure === "early") emit({ kind: "notification", method: "turn/completed", params: { threadId: id, turn } })
        return { turn }
      }
      if (method === "turn/steer") return { turnId: p.expectedTurnId }
      return {}
    },
    reply() {}, replyError() {}, onFrame() { return () => {} }, async close() {},
  }
  const observers = new Set<(frame: Frame, rpc: Rpc) => void>()
  vi.spyOn(Runtime.prototype, "onFrame").mockImplementation(fn => {
    observers.add(fn)
    return () => observers.delete(fn)
  })
  emit = frame => observers.forEach(fn => fn(frame, rpc))
  app = buildApp(config, db)
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(rpc)
  const token = randomBytes(32).toString("base64url")
  const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("owner", digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  const session = app.projects.forSession("owner")
  projectId = (await session.register("Work", await session.preview(root, false))).id
})

afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("rejects whitespace and oversized sends before RPC", async () => {
  expect((await post({ ...send(), text: " \n " })).statusCode).toBe(400)
  expect((await post({ ...send(), text: "é".repeat(132000) })).statusCode).toBe(413)
  expect(calls).toEqual([])
})

it("does not repeat an accepted first send after lost acknowledgement", async () => {
  failure = "lost"
  const input = send()
  const retryAfterLoss = async () => {
    await post(input)
    return (await post(input)).json()
  }
  expect(await retryAfterLoss()).toMatchObject({state:"uncertain"})
  expect(count("thread/start")).toBe(1)
  expect(count("turn/start")).toBe(1)
  expect(count("turn/steer")).toBe(0)
  expect((await post(send("created"))).statusCode).toBe(409)
  expect((await lookup(input.opId)).json()).toMatchObject({ state: "uncertain", threadId: "created" })
  expect(count("thread/turns/list")).toBe(1)
})

it("identifies the project and kind of submission after a reload", async () => {
  failure = "reject"
  for (const input of [send(), send("existing")]) {
    await post(input)
    expect((await lookup(input.opId)).json()).toMatchObject({
      projectId, firstSend: !input.threadId, threadId: input.threadId ?? "created", state: "rejected",
    })
  }
})

it("reuses a known rejected first thread on explicit retry", async () => {
  failure = "reject"
  const input = send()
  expect((await post(input)).json()).toMatchObject({ state: "rejected", threadId: "created" })
  failure = null
  expect((await post(send("created"))).json()).toMatchObject({ state: "accepted" })
  expect(count("thread/start")).toBe(1)
  expect(calls[0]).toEqual(["thread/start", { cwd: root }])
  expect(calls.find(([method]) => method === "turn/start")?.[1]).toMatchObject({ clientUserMessageId: input.opId })
})

it("admits one competing start while other threads progress", async () => {
  const results = await Promise.all(["a", "a", "b"].map(id => post(send(id))))
  expect(results.map(r => r.statusCode).sort()).toEqual([200, 200, 409])
  expect(count("thread/resume")).toBe(2)
  expect(count("turn/start")).toBe(2)
  expect((await app.inject({ method: "DELETE", url: "/api/projects/" + projectId, headers })).statusCode).toBe(409)
})

it("deduplicates first sends and rejects changes to the target or body", async () => {
  const input = send()
  await Promise.all([post(input), post(input)])
  expect(count("thread/start")).toBe(1)
  expect((await post({ ...input, threadId: "a" })).statusCode).toBe(409)
  expect((await post({ ...input, text: "changed" })).statusCode).toBe(409)
  expect((await lookup(input.opId)).json()).toMatchObject({ state: "accepted", turnId: "turn-created" })
  expect(JSON.stringify(db.prepare("SELECT * FROM operations").all())).not.toContain(input.text)
})

it("rejects stale Stop and Steer, forwards matching controls only", async () => {
  await post(send("a"))
  const target = { projectId, threadId: "a" }
  expect((await post({ ...target, turnId: "old" }, "/api/stop")).statusCode).toBe(409)
  expect((await post({ ...send("a"), expectedTurnId: "old" })).statusCode).toBe(409)
  expect((await post({ ...send("a"), expectedTurnId: "turn-a" })).statusCode).toBe(200)
  expect((await post({ ...target, turnId: "turn-a" }, "/api/stop")).statusCode).toBe(204)
  expect(count("turn/interrupt")).toBe(1)
  expect(count("turn/steer")).toBe(1)
})

it("releases idle work even if completion precedes the reply", async () => {
  failure = "early"
  expect((await post(send("a"))).json()).toMatchObject({ state: "accepted" })
  expect(count("thread/unsubscribe")).toBe(1)
  expect((await post(send("a"))).statusCode).toBe(200)
})

it("reconciles an interrupted start by native clientId without replay", async () => {
  const request = send()
  await post(request)
  db.prepare("UPDATE operations SET state='pending', turnId=NULL, settledAt=NULL").run()
  const previous = app.runtime.current!
  await app.close()
  app = buildApp(readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") }), db)
  vi.spyOn(app.runtime, "current", "get").mockReturnValue({
    ...previous, generation: "restarted",
  })
  nativeTurns = [{ id: "original", status: "completed", items: [
    { id: "server-id", clientId: request.opId, type: "userMessage", content: [{ type: "text", text: request.text }] },
  ] }]
  expect((await post(request)).json()).toMatchObject({ state: "uncertain", threadId: "created" })
  expect((await lookup(request.opId)).json()).toMatchObject({ state: "accepted", turnId: "original" })
  expect((await post(request)).json()).toMatchObject({ state: "accepted", turnId: "original" })
})

it("prunes old settled entries but refuses new sends at outstanding capacity", async () => {
  const input = send()
  await post(input)
  db.exec("UPDATE operations SET settledAt=0")
  await post(send("b"))
  expect((await lookup(input.opId)).statusCode).toBe(404)
  const reserve = db.prepare(`INSERT INTO operations (opId,projectId,fingerprint,generation,phase,state)
    VALUES (?,?,'hash','old','create','uncertain')`)
  for (let i = 0; i < 256; i++) reserve.run(randomUUID(), projectId)
  expect((await post(send("c"))).statusCode).toBe(503)
  expect(count("turn/start")).toBe(2)
})

it("reserves the project before the first asynchronous validation", async () => {
  const request = send()
  const pending = app.turns.submit(request)
  expect(app.turns.busy(projectId)).toBe(true)
  expect(await app.turns.submit(request)).toMatchObject({ state: "pending" })
  await pending
})

it("ignores a stale completion and clears active work on exit", async () => {
  await post(send("a"))
  emit({ kind: "notification", method: "turn/completed", params: { threadId: "a", turn: { id: "old" } } })
  expect(app.turns.active("a")).toBe("turn-a")
  emit({ kind: "exit" })
  expect(app.turns.active("a")).toBeUndefined()
  expect(app.turns.busy(projectId)).toBe(false)
})

it("reviews project history if an interrupted first send left no visible thread", async () => {
  failure = "lost"
  const input = send()
  await post(input)
  vi.spyOn(app.history, "read").mockRejectedValue(new HistoryError(404, "Unknown thread"))
  expect((await lookup(input.opId)).json()).toMatchObject({ state: "uncertain", threadId: "created" })
  expect(calls.at(-1)?.[0]).toBe("thread/list")
  expect((await post(input)).json()).toMatchObject({ state: "uncertain" })
  expect(count("turn/start")).toBe(1)
})

it.each(["thread/read", "thread/unsubscribe"])("allows a later send after cleanup fails at %s", async method => {
  await post(send("a"))
  const rpc = app.runtime.current!
  const call = rpc.call
  let failed = false
  vi.spyOn(rpc, "call").mockImplementation(async (name, params) => {
    if (!failed && name === method) {
      failed = true
      throw new Error("temporary failure")
    }
    return call(name, params)
  })
  emit({ kind: "notification", method: "turn/completed", params: { threadId: "a", turn: { id: "turn-a" } } })
  expect((await post(send("a"))).json()).toMatchObject({ state: "accepted" })
  expect(failed).toBe(true)
  expect(count("thread/unsubscribe")).toBe(1)
  expect(count("turn/start")).toBe(2)
})

it("keeps a recovered receipt when a concurrent lookup misses after acceptance", async () => {
  failure = "lost"
  const { opId } = await app.turns.submit(send())
  const delay = Promise.withResolvers<void>()
  vi.spyOn(app.history, "read").mockImplementationOnce(async () => {
    await delay.promise
    return { items: [], next: null }
  }).mockResolvedValueOnce({
    items: [{ id: "accepted-turn", state: "completed", items: [
      { id: opId, clientId: opId, type: "userMessage", text: "message" },
    ] }], next: null,
  })
  const pending = app.turns.lookup(opId)
  const recovered = await app.turns.lookup(opId)
  delay.resolve()
  expect(recovered).toMatchObject({ state: "accepted", turnId: "accepted-turn" })
  expect(await pending).toEqual(recovered)
  expect(await app.turns.lookup(opId)).toEqual(recovered)
})

it("exposes only unresolved receipts on the authenticated snapshot and keeps the guard until reviewed", async () => {
  failure = "lost"
  const input = send("existing")
  await post(input)
  expect((await app.inject("/api/snapshot")).statusCode).toBe(401)
  const unresolved = async () => (await app.inject({ url: "/api/snapshot", headers })).json().unresolved
  expect(await unresolved()).toEqual([{ opId: input.opId, projectId, threadId: "existing", firstSend: false, state: "uncertain" }])
  expect((await post(send("existing"))).statusCode).toBe(409)
  expect((await lookup(input.opId)).json().state).toBe("uncertain")
  expect(await unresolved()).toEqual([])
  failure = null
  expect((await post(send("existing"))).json().state).toBe("accepted")
})

it("frees outstanding capacity after removal without replaying abandoned operations", async () => {
  const reserve = db.prepare(`INSERT INTO operations (opId,projectId,fingerprint,generation,phase,state)
    VALUES (?,?,'hash','old','create','uncertain')`)
  for (let i = 0; i < 256; i++) reserve.run(randomUUID(), projectId)
  expect((await app.inject({ method: "DELETE", url: "/api/projects/" + projectId, headers })).statusCode).toBe(204)
  const session = app.projects.forSession("owner")
  projectId = (await session.register("Work", await session.preview(root, false))).id
  expect((await post(send())).json().state).toBe("accepted")
  expect(count("turn/start")).toBe(1)
})

it("fences stale normal sends after a reviewer round trip and preserves steering", async () => {
  const change = (choice: string | null, revision: number) => post({ projectId, threadId: "t", choice, revision }, "/api/reviewer")
  expect((await change("auto_review", 0)).json()).toMatchObject({ choice: "auto_review", revision: 1 })
  expect((await change("user", 0)).statusCode).toBe(409)
  expect((await change("user", 1)).json()).toMatchObject({ choice: "user", revision: 2 })
  for (const reviewerRevision of [undefined, 0, 1]) {
    expect((await post({ ...send("t"), reviewerRevision })).statusCode).toBe(409)
  }
  expect(count("turn/start")).toBe(0)
  expect(count("thread/resume")).toBe(0)
  const input = { ...send("t"), reviewerRevision: 2 }
  expect((await post(input)).json().state).toBe("accepted")
  expect(calls.find(([m]) => m === "turn/start")?.[1]).toEqual({
    threadId: "t", input: [{type:"text",text:input.text}], clientUserMessageId: input.opId, approvalsReviewer: "user",
  })
  expect((await change("auto_review", 2)).statusCode).toBe(200)
  expect((await post({ ...send("t"), expectedTurnId: "turn-t" })).json().state).toBe("accepted")
  expect(calls.find(([m]) => m === "turn/steer")?.[1]).not.toHaveProperty("approvalsReviewer")
  expect((await post({ ...send("t"), expectedTurnId: "turn-t", reviewerRevision: 3 })).statusCode).toBe(400)
  expect((await change(null, 3)).json()).toMatchObject({ choice: null, revision: 4 })
})

it("applies a draft reviewer only to normal turns, including known empty retries", async () => {
  failure = "reject"
  const first = { ...send(), draftReviewer: "auto_review" }
  expect((await post(first)).json()).toMatchObject({ state: "rejected", threadId: "created" })
  expect(calls[0]).toEqual(["thread/start", {cwd:root}])
  expect((await post({...send("created"), draftReviewer:"user"})).statusCode).toBe(400)
  failure = null
  expect((await post({...send("created"), reviewerRevision:1})).json().state).toBe("accepted")
  expect(calls.filter(([m]) => m === "turn/start").map(([,p]) => p.approvalsReviewer)).toEqual(["auto_review","auto_review"])
  expect(count("thread/start")).toBe(1)
})

it("omits inherited reviewer and accepts only known routing overrides", async () => {
  expect((await post({...send(), draftReviewer:"never"})).statusCode).toBe(400)
  await post(send("t"))
  expect(calls.find(([m]) => m === "turn/start")?.[1]).not.toHaveProperty("approvalsReviewer")
  emit({kind:"notification", method:"thread/settings/updated", params:{threadId:"t",threadSettings:{approvalsReviewer:"user"}}})
  expect((await app.live.snapshot({projectId,threadId:"t"})).reviewer).toMatchObject({choice:null,revision:0,observed:"user"})
})

it("keeps an incompatible reviewer blocked on a rejected empty retry until reset", async () => {
  const rpc = app.runtime.current!
  const call = rpc.call.bind(rpc)
  vi.spyOn(rpc, "call").mockImplementation(async (m, p) => m === "thread/start"
    ? { thread: { id: "created", cwd: root }, approvalsReviewer: "guardian_subagent" } : call(m, p))
  const first = { ...send(), draftReviewer: "auto_review" }
  await post(first)
  expect((await lookup(first.opId)).json()).toMatchObject({ state: "rejected", threadId: "created" })
  const target = { projectId, threadId: "created" }
  expect(app.turns.reviewer(target).availability).toBe("unsupported")
  expect((await post({ ...send("created"), reviewerRevision: 1 })).statusCode).toBe(409)
  expect(count("turn/start")).toBe(0)
  expect((await post({ ...target, revision: 1, choice: null }, "/api/reviewer")).statusCode).toBe(200)
  expect((await post({ ...send("created"), reviewerRevision: 2 })).json().state).toBe("accepted")
})

it.each(["revoked", "changed"])("checks again before dispatch when the session or reviewer is %s", async reason => {
  const rpc = app.runtime.current!
  const call = rpc.call.bind(rpc)
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  vi.spyOn(rpc, "call").mockImplementation(async (m, p) => {
    if (m === "config/read") { entered.resolve(); await gate.promise }
    return call(m, p)
  })
  const pending = post(send("t")).then(r => r.statusCode)
  await entered.promise
  if (reason === "revoked") db.exec("DELETE FROM sessions")
  else expect((await post({ projectId, threadId: "t", choice: "user", revision: 0 }, "/api/reviewer")).statusCode).toBe(200)
  gate.resolve()
  expect(await pending).toBe(reason === "revoked" ? 401 : 409)
  expect(count("turn/start")).toBe(0)
  expect(app.turns.target("t")).toBeUndefined()
})

it("retains explicit policy refusals without treating every invalid parameter as policy", async () => {
  const rpc = app.runtime.current!
  const call = rpc.call.bind(rpc)
  vi.spyOn(rpc, "call").mockImplementation(async (m, p) => {
    if (m === "turn/start") throw Object.assign(new Error(), { code: -32602, category: "reviewer_restricted" })
    return call(m, p)
  })
  expect((await post({ ...send(), draftReviewer: "auto_review" })).json().state).toBe("rejected")
  expect(app.turns.reviewer({ projectId, threadId: "created" }).availability).toBe("restricted")
})

it.each(["thread/resume", "thread/start", "config/read"])("refuses a changed inherited reviewer after async %s", async method => {
  const rpc = app.runtime.current!
  const call = rpc.call.bind(rpc)
  vi.spyOn(rpc, "call").mockImplementation(async (m, p) => {
    const result = await call(m, p)
    if (m === method) app.preferences.set({ key: "reviewer", revision: 0, choice: "auto_review" })
    return result
  })
  const input = method === "thread/start" ? send() : { ...send("existing"), reviewerRevision: 0 }
  const response = await post({ ...input, defaultReviewerRevision: 0 })
  expect(response.statusCode).toBe(409)
  expect(count("turn/start")).toBe(0)
  if (method === "thread/start") {
    expect((await lookup(input.opId)).json()).toMatchObject({ state: "rejected", threadId: "created" })
    expect((await post({ ...send("created"), reviewerRevision: 0, defaultReviewerRevision: 0 })).statusCode).toBe(409)
    expect((await post({ ...send("created"), reviewerRevision: 0, defaultReviewerRevision: 1 })).json().state).toBe("accepted")
    expect(count("thread/start")).toBe(1)
    expect(calls.find(([m]) => m === "turn/start")?.[1].approvalsReviewer).toBe("auto_review")
  }
})

it("requires reviewed inheritance after a global edit while leaving explicit choices and steering independent", async () => {
  app.preferences.set({ key: "reviewer", revision: 0, choice: "user" })
  expect((await post(send())).statusCode).toBe(409)
  expect((await post(send("existing"))).statusCode).toBe(409)
  expect(count("thread/start")).toBe(0)
  expect((await post({ ...send(), draftReviewer: "user", defaultReviewerRevision: 1 })).statusCode).toBe(400)
  const first = { ...send(), defaultReviewerRevision: 1 }
  expect((await post(first)).json().state).toBe("accepted")
  expect((await post({ ...first, defaultReviewerRevision: 2 })).statusCode).toBe(409)
  const target = { projectId, threadId: "t" }
  await post({ ...target, revision: 0, choice: "user" }, "/api/reviewer")
  app.preferences.set({ key: "reviewer", revision: 1, choice: "auto_review" })
  expect((await post({ ...send("t"), reviewerRevision: 1, defaultReviewerRevision: 2 })).statusCode).toBe(400)
  expect((await post({ ...send("t"), reviewerRevision: 1 })).json().state).toBe("accepted")
  expect(calls.filter(([m]) => m === "turn/start").map(([, p]) => p.approvalsReviewer)).toEqual(["user", "user"])
  const steer = { ...send("t"), expectedTurnId: "turn-t" }
  expect((await post({ ...steer, defaultReviewerRevision: 2 })).statusCode).toBe(400)
  expect((await post(steer)).json().state).toBe("accepted")
  expect(calls.find(([m]) => m === "turn/steer")?.[1]).not.toHaveProperty("approvalsReviewer")
})

it("blocks inherited overrides after a managed refusal without fallback", async () => {
  app.preferences.set({ key: "reviewer", revision: 0, choice: "auto_review" })
  const rpc = app.runtime.current!
  const call = rpc.call.bind(rpc)
  let attempts = 0
  vi.spyOn(rpc, "call").mockImplementation(async (m, p) => {
    if (m !== "turn/start") return call(m, p)
    attempts++
    throw Object.assign(new Error(), { code: -32602, category: "reviewer_restricted" })
  })
  expect((await post({ ...send(), defaultReviewerRevision: 1 })).json().state).toBe("rejected")
  expect((await post({ ...send("created"), reviewerRevision: 0, defaultReviewerRevision: 1 })).statusCode).toBe(409)
  expect(attempts).toBe(1)
})

it("requires review of unresolved first sends even if the reviewer or legacy fingerprint changes", async () => {
  failure = "lost"
  const first = { ...send(), defaultReviewerRevision: 0 }
  expect((await post(first)).json().state).toBe("uncertain")
  app.preferences.set({ key: "reviewer", revision: 0, choice: "user" })
  expect((await post({ ...send(), defaultReviewerRevision: 1 })).statusCode).toBe(409)
  expect((await post({ ...send(), draftReviewer: "user" })).statusCode).toBe(409)
  const legacy = createHash("sha256").update(JSON.stringify({ text: first.text })).digest("hex")
  db.prepare("UPDATE operations SET fingerprint=? WHERE opId=?").run(legacy, first.opId)
  expect((await post({ ...send(), draftReviewer: "auto_review" })).statusCode).toBe(409)
  expect((await post({ ...first, defaultReviewerRevision: undefined })).json().state).toBe("uncertain")
  expect((await lookup(first.opId)).json().state).toBe("uncertain")
  expect(count("thread/start")).toBe(1)
})

it("allows opt-in only on a capable runtime and withdrawal after capability loss", async () => {
  const edit = (enabled: boolean, revision: number) => post({ key: "naming", enabled, revision }, "/api/preferences")
  expect((await edit(true, 0)).statusCode).toBe(409)
  const original = app.runtime.current!
  const capable = { ...original, generation: "verified", sample: vi.fn() }
  const current = vi.spyOn(app.runtime, "current", "get").mockReturnValue(capable)
  expect((await app.live.snapshot()).titlesAvailable).toBe(true)
  expect((await edit(true, 0)).json().naming).toEqual({ enabled: true, revision: 1 })
  current.mockReturnValue(null)
  expect((await app.live.snapshot()).titlesAvailable).toBe(false)
  expect((await edit(false, 1)).json().naming).toEqual({ enabled: false, revision: 2 })
  expect(capable.sample).not.toHaveBeenCalled()
})

it.each([-32600, -32601])("keeps suggestions disabled after prediction rejection evidence %i", async code => {
  const rpc = app.runtime.current!
  const original = rpc.call.bind(rpc)
  const call = vi.spyOn(rpc, "call").mockImplementation(async (method, params) => {
    if (method === "thread/prediction/request") throw Object.assign(new Error(), { code })
    return original(method, params)
  })
  // Reproduce previously recorded rejection using the synthetic client only.
  await createPredictions(app, true).predict({ projectId, threadId: "a" }, "previous")
  expect(call).toHaveBeenCalledWith("thread/prediction/request", { threadId: "a", sourceTurnId: "previous" })
  call.mockClear()
  expect((await post(send("a"))).json().state).toBe("accepted")
  emit({ kind: "notification", method: "turn/completed",
    params: { threadId: "a", turn: { id: "turn-a", status: "completed" } } })
  await vi.waitFor(() => expect(count("thread/unsubscribe")).toBe(1))
  expect(call.mock.calls.filter(([method]) => method === "thread/prediction/request")).toHaveLength(0)
  expect((await app.live.snapshot()).prediction).toBeUndefined()
})
