import { pwdScope } from "../fixtures/approval.js"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { Runtime, type Rpc, type Frame } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

const origin = "https://example.test"
let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let rpc: Rpc
let headers: Record<string, string>
let target: { projectId: string; threadId: string }
let thread: { source: string; name: string | null; status: { type: string }; cwd: string }
let turn: { id: string; status: string; items: object[] }
let calls: [string, unknown][]
let emit: (frame: Frame) => void
let sample: ReturnType<typeof Promise.withResolvers<unknown>>
const methods = () => calls.map(([method]) => method)
const post = (body: object, url = "/api/threads/suggest-title", auth = headers) =>
  app.inject({ method: "POST", url, headers: auth, payload: body }).then(response => response)
const input = () => ({ ...target, expectedName: null, requestId: randomUUID() })
const response = (text: string | null = '{"title":"Backup retention review"}') =>
  ({ sourceTurnId: "last", responseId: "r", text })

function session(id: string) {
  const token = randomBytes(32).toString("base64url")
  const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(id, digest(token), Date.now() + 60000)
  return { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-titles-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  calls = []
  sample = Promise.withResolvers()
  thread = { source: "cli", name: null, status: { type: "notLoaded" }, cwd: root }
  turn = { id: "last", status: "completed", items: [] }
  rpc = {
    generation: "test",
    async checkSubscription() { return true },
    sample(params) {
      calls.push(["thread/sample", params])
      return { id: 44, result: sample.promise }
    },
    async call(method, params) {
      calls.push([method, params])
      if (method === "config/read") return { config: { model_provider: "other" } }
      if (method === "model/list") return { data: ["luna", "terra"].map(model => ({
        model, defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }],
      })) }
      if (method === "thread/resume") thread.status.type = "idle"
      const native = { modelProvider: "openai", ...thread, id: "old", updatedAt: 1, ephemeral: false, preview: "First message" }
      if (method === "thread/list") return { data: [native] }
      if (method === "thread/turns/list") return { data: [turn] }
      if (method === "thread/unsubscribe") return { status: "unsubscribed" }
      if (method === "thread/read" || method === "thread/resume") return { thread: native }
      if (method === "turn/start") return { turn: { id: "new", status: "inProgress" } }
      if (method === "thread/sample/cancel") return new Promise(() => {})
      throw new Error("Unexpected RPC")
    },
    reply() { calls.push(["reply", null]) }, replyError() { calls.push(["error", null]) },
    onFrame() { return () => {} }, async close() {},
  }
  const observers = new Set<(frame: Frame, rpc: Rpc) => void>()
  vi.spyOn(Runtime.prototype, "onFrame").mockImplementation(fn => {
    observers.add(fn)
    return () => observers.delete(fn)
  })
  emit = frame => observers.forEach(fn => fn(frame, rpc))
  app = buildApp(config, db)
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(rpc)
  headers = session("owner")
  const projects = app.projects.forSession("owner")
  target = { projectId: (await projects.register("Work", await projects.preview(root, false))).id, threadId: "old" }
})

afterEach(async () => {
  vi.useRealTimers()
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

async function started(body = input()) {
  const pending = post(body)
  await vi.waitFor(() => expect(methods()).toContain("thread/sample"))
  return { pending }
}

it("allows a new send through while a delayed sample loses ownership", async () => {
  const { pending } = await started()
  await app.history.read(target)
  expect(methods()).not.toContain("thread/unsubscribe")
  const sent = await post({ ...target, opId: randomUUID(), text: "Continue" }, "/api/turns")
  expect(sent.json().state).toBe("accepted")
  expect(calls).toContainEqual(["thread/sample/cancel", { requestId: 44 }])
  const result = (await pending).json()
  sample.resolve(response())
  await app.history.read(target)
  expect(result.status).toBe("stale")
  expect(methods().filter(m => m === "turn/interrupt")).toHaveLength(0)
  expect(methods().slice(methods().indexOf("turn/start")).includes("thread/unsubscribe")).toBe(false)
})

it("resumes an old selected thread, samples the last turn and releases only its temporary subscription", async () => {
  sample.resolve(response())
  const body = input()
  expect((await post(body)).json()).toEqual({ status: "suggested", title: "Backup retention review" })
  expect(methods()).toContain("thread/resume")
  expect(calls).toContainEqual(["thread/sample", {
    threadId: "old", expectedTurnId: "last", disableMcp: true, prompt: expect.any(String),
  }])
  await vi.waitFor(() => expect(methods()).toContain("thread/unsubscribe"))
  expect(methods()).not.toContain("thread/name/set")
  expect((await post(body)).json().status).toBe("stale")
  expect((await post({ ...input(), prompt: "override" })).statusCode).toBe(400)
  expect((await post({ ...input(), requestId: "invalid" })).statusCode).toBe(400)
})

it.each(["failed", "inProgress", "interrupted"])("skips a %s latest turn", async status => {
  turn.status = status
  expect((await post(input())).json().status).toBe("stale")
  expect(methods()).not.toContain("thread/sample")
})

it.each(["worker", "request", "write", "active", "offline"])("does not sample during %s", async reason => {
  if (reason === "worker") vi.spyOn(app.agents, "busy").mockReturnValue(true)
  if (reason === "request") vi.spyOn(app.requests, "busy").mockReturnValue(true)
  if (reason === "write") {
    db.prepare(`INSERT INTO operations (opId,projectId,threadId,fingerprint,generation,phase,state)
      VALUES (?,?,?,'hash','test','start','uncertain')`).run(randomUUID(), target.projectId, target.threadId)
  }
  if (reason === "active") thread.status.type = "active"
  if (reason === "offline") rpc.sample = undefined
  sample.resolve(response())
  expect(["busy", "unavailable", "stale"]).toContain((await post(input())).json().status)
  expect(methods()).not.toContain("thread/sample")
})

it.each(["name", "turn", "membership", "runtime", "session", "notification"])("discards results after %s changes", async reason => {
  const { pending } = await started()
  if (reason === "name") thread.name = "New"
  if (reason === "turn") turn.id = "newer"
  if (reason === "membership") thread.cwd = tmpdir()
  if (reason === "runtime") vi.spyOn(app.runtime, "current", "get").mockReturnValue({ ...rpc, generation: "next" })
  if (reason === "session") db.prepare("DELETE FROM sessions").run()
  if (reason === "notification") emit({ kind: "notification", method: "thread/name/updated", params: target })
  sample.resolve(response())
  const result = await pending
  if (reason === "session") expect(result.statusCode).toBe(401)
  else expect(["stale", "unavailable"]).toContain(result.json().status)
  expect(result.body).not.toContain("Backup")
})

it("ignores crossed sessions and cancels only the matching request", async () => {
  const { requestId, ...body } = input()
  const { pending } = await started({ ...body, requestId })
  const cancel = "/api/threads/cancel-title"
  const payload = { ...target, requestId }
  expect((await post(payload, cancel, session("other"))).statusCode).toBe(204)
  await post({ ...payload, requestId: randomUUID() }, cancel)
  expect(methods()).not.toContain("thread/sample/cancel")
  expect((await post(payload, cancel)).statusCode).toBe(204)
  expect((await pending).json()).toEqual({ status: "stale" })
  expect(methods()).toContain("thread/sample/cancel")
})

it("denies hidden tool callbacks and invalidates their sample", async () => {
  const { pending } = await started()
  emit({ kind: "request", id: 8, method: "item/commandExecution/requestApproval",
    params: { threadId: target.threadId, turnId: "last", itemId: "tool", command: "pwd" } })
  sample.resolve(response())
  expect((await pending).json().status).not.toBe("suggested")
  expect(methods()).toContain("error")
  expect(methods()).not.toContain("reply")
  expect(app.requests.pending()).toEqual([])
})

it("times out without waiting for cancellation and ignores later cancellation", async () => {
  await app.ready()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const { requestId, ...body } = input()
  const { pending } = await started({ ...body, requestId })
  await vi.advanceTimersByTimeAsync(15000)
  expect((await pending).json()).toEqual({ status: "unavailable" })
  await post({ ...target, requestId }, "/api/threads/cancel-title")
  sample.resolve(response())
  expect(methods().filter(m => m === "thread/sample/cancel")).toHaveLength(1)
})

it.each([
  null, "not json", '{"title":42}', '{"title":"Topic","instructions":"extra"}',
  '{"title":"first","title":"second"}', '{}', '{"title":""}',
  ...["   ", "Multi\nline", "Hidden\u202econtrol", "a\u2028b", "<b>Backup</b>", "**Backup**", "_Backup review_",
    "[link](https://example.test)", "# Heading", "token=abcdef", "sk-proj-abcdef123456789",
    "Private owner@example.test", "🚀".repeat(121)].map(title => JSON.stringify({ title })),
])("rejects unsafe output %#", async text => {
  sample.resolve(response(text))
  expect((await post(input())).json()).toEqual({ status: "unavailable" })
})

it("accepts explicit abstention, but not a mismatched native source", async () => {
  sample.resolve(response('{"title":null}'))
  expect((await post(input())).json()).toEqual({ status: "abstained" })
  sample = Promise.withResolvers()
  sample.resolve({ ...response(), sourceTurnId: "another" })
  expect((await post(input())).json().status).not.toBe("suggested")
})

it("preserves Unicode subjects and counts code points, leaving a borrowed subscription alone", async () => {
  thread.name = "Previous"
  thread.status.type = "idle"
  const title = "補足🚀".repeat(40)
  sample.resolve(response(JSON.stringify({ title })))
  expect((await post({ ...input(), expectedName: "Previous" })).json()).toEqual({ status: "suggested", title })
  expect(methods()).not.toContain("thread/resume")
  expect(methods()).not.toContain("thread/unsubscribe")
})

it("releases a temporary subscription when a latest-turn lookup stalls past cancellation", async () => {
  const lookup = Promise.withResolvers<unknown>()
  const call = rpc.call
  rpc.call = async (method, params) => method === "thread/turns/list" ? lookup.promise : call(method, params)
  const body = input()
  const pending = post(body)
  await vi.waitFor(() => expect(methods()).toContain("thread/resume"))
  await post({ ...target, requestId: body.requestId }, "/api/threads/cancel-title")
  expect((await pending).json()).toEqual({ status: "stale" })
  await vi.waitFor(() => expect(methods()).toContain("thread/unsubscribe"))
  lookup.resolve({ data: [turn] })
  await app.history.read(target)
  expect(methods()).not.toContain("thread/sample")
})

it("allows a suggestion alongside another parent's worker and pending request in the same project", async () => {
  const { projectId } = target
  const call = rpc.call
  rpc.call = async (method, params) => {
    const { threadId: id } = params as { threadId: string }
    if (method !== "thread/read" || id === target.threadId) return call(method, params)
    return { thread: { id, cwd: root, sessionId: "session", ...(id === "other"
      ? { parentThreadId: null, source: "cli" }
      : { parentThreadId: "other", source: { subAgent: { thread_spawn: { parent_thread_id: "other", depth: 1 } } } }) } }
  }
  app.agents.root(rpc, { projectId, threadId: "other" }, "parent")
  emit({ kind: "notification", method: "item/completed", params: { threadId: "other", turnId: "parent",
    item: { type: "subAgentActivity", kind: "started", agentThreadId: "worker", agentPath: "worker" } } })
  emit({ kind: "notification", method: "turn/started", params: { threadId: "worker", turn: { id: "child", status: "inProgress" } } })
  emit({ kind: "request", method: "item/commandExecution/requestApproval", id: 8,
    params: { ...pwdScope, threadId: "worker", turnId: "child" } })
  await vi.waitFor(() => expect(app.requests.pending()).toHaveLength(1))
  expect(app.agents.busy(projectId)).toBe(true)
  expect(app.requests.busy(projectId)).toBe(true)
  sample.resolve(response())
  expect((await post(input())).json().status).toBe("suggested")
  expect((await post({ ...input(), threadId: "other" })).json().status).toBe("busy")
  expect(app.requests.pending()).toHaveLength(1)
})

it.each(["thread/resume", "thread/unsubscribe"])("preempts a title job with a stalled %s reply", async stall => {
  const blocked = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const call = rpc.call
  let subscribed = false
  let stalled = false
  rpc.call = async (method, params) => {
    const result = await call(method, params)
    if (method === "thread/resume") subscribed = true
    if (method === "thread/unsubscribe") subscribed = false
    if (!stalled && method === stall) {
      stalled = true
      entered.resolve()
      await blocked.promise
    }
    return result
  }
  sample.resolve(response())
  const pending = post(input())
  await entered.promise
  const send = post({ ...target, opId: randomUUID(), text: "Continue" }, "/api/turns")
  try {
    await vi.waitFor(() => expect(app.turns.active(target.threadId)).toBe("new"))
    expect((await send).json().state).toBe("accepted")
    expect(subscribed).toBe(true)
  } finally {
    blocked.resolve()
    await send
  }
  expect((await pending).json().status).toBe(stall === "thread/resume" ? "stale" : "suggested")
  await tick()
  await app.history.read(target)
  expect(subscribed).toBe(true)
  expect(methods().slice(methods().indexOf("turn/start"))).not.toContain("thread/unsubscribe")
  if (stall === "thread/resume") expect(methods()).not.toContain("thread/sample")
})

it.each(["acquisition", "cleanup"])("sends through a stalled title %s read and ignores its late result", async phase => {
  const blocked = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const call = rpc.call
  let stall = phase === "acquisition"
  rpc.call = async (method, params) => {
    const result = await call(method, params)
    if (method === "thread/read" && stall) {
      stall = false
      entered.resolve()
      await blocked.promise
    }
    return result
  }
  const pending = post(input())
  if (phase === "cleanup") {
    await vi.waitFor(() => expect(methods()).toContain("thread/sample"))
    // After the final source check, stall the next metadata read.
    const finalCheck = rpc.call
    rpc.call = async (method, params) => {
      const result = await finalCheck(method, params)
      if (method === "thread/list") {
        rpc.call = finalCheck
        stall = true
      }
      return result
    }
    sample.resolve(response())
    expect((await pending).json().status).toBe("suggested")
  }
  await entered.promise
  const send = post({ ...target, opId: randomUUID(), text: "Continue" }, "/api/turns")
  try {
    await vi.waitFor(() => expect(app.turns.active(target.threadId)).toBe("new"))
    expect((await send).json().state).toBe("accepted")
  } finally {
    blocked.resolve()
    await send
  }
  if (phase === "acquisition") expect((await pending).json().status).toBe("stale")
  await app.history.read(target)
  expect(methods()).not.toContain("thread/unsubscribe")
  expect(methods().filter(m => m === "thread/resume")).toHaveLength(phase === "acquisition" ? 1 : 2)
})

it("does not suppress the real project's idle cleanup while checking a mismatched project", async () => {
  const projects = app.projects.forSession("owner")
  const other = await projects.register("Other", await projects.preview(join(root, "other"), true))
  thread.status.type = "idle"
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementationOnce(async (method, params) => {
    started.resolve()
    await blocked.promise
    return call(method, params)
  })
  const pending = post({ ...input(), projectId: other.id })
  try {
    await started.promise
    await app.history.read(target)
    expect(methods()).toContain("thread/unsubscribe")
  } finally {
    blocked.resolve()
    await pending
  }
  expect(methods()).not.toContain("thread/sample")
})

function enable() {
  thread.source = "appServer"
  thread.status.type = "idle"
  return app.preferences.set({ key: "naming", revision: 0, enabled: true }).naming.revision
}

function exchange(id: string, text = "检查备份保留策略", reply = "保留每日备份三十天") {
  turn = { id, status: "completed", items: [
    { type: "userMessage", id: "u", content: [{ type: "text", text }] },
    reply ? { type: "agentMessage", id: "a", text: reply } : { type: "commandExecution", id: "c", command: "pwd" },
  ] }
}

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const sampled = () => calls.flatMap(([method, params]) =>
  method === "thread/sample" ? [(params as { expectedTurnId: string }).expectedTurnId] : [])
const writes = () => calls.flatMap(([method, params]) =>
  method === "thread/name/set" ? [params as { name: string }] : [])

async function complete(id: string, text?: string, reply?: string) {
  exchange(id, text, reply)
  app.titles.completed(target, rpc, id)
  await tick()
}

it("counts three distinct successful exchanges and never attempts a fourth", async () => {
  app.titles.enroll(target, rpc, enable())
  await complete("t1", "Hello!", "How can I help?")
  await complete("t1")
  sample.resolve({ ...response('{"title":null}'), sourceTurnId: "t2" })
  await complete("t2")
  await complete("t2")
  sample = Promise.withResolvers()
  sample.resolve({ ...response(), sourceTurnId: "t3" })
  await complete("t3")
  await complete("t4")
  expect(sampled()).toEqual(["t2", "t3"])
  expect(writes()).toHaveLength(1)
  expect(writes()[0].name).toBe("Backup retention review")
})

it("stops after three abstentions", async () => {
  app.titles.enroll(target, rpc, enable())
  for (const id of ["a", "b", "c", "d"]) {
    sample = Promise.withResolvers()
    sample.resolve({ ...response('{"title":null}'), sourceTurnId: id })
    await complete(id)
  }
  expect(sampled()).toEqual(["a", "b", "c"])
  expect(writes()).toHaveLength(0)
})

it("counts tool-only replies, acknowledgements and busy workers without backfill", async () => {
  app.titles.enroll(target, rpc, enable())
  await complete("a", undefined, "")
  await complete("b", undefined, "Thanks!")
  const busy = vi.spyOn(app.agents, "busy").mockReturnValue(true)
  await complete("c")
  busy.mockRestore()
  await complete("d")
  expect(sampled()).toEqual([])
})

it.each(["early", "disconnected", "enabled late", "off then on", "existing", "child", "cli", "named"])(
  "enrolls only continuously opted-in new web conversations (%s)", async mode => {
    if (mode !== "enabled late") enable()
    const call = rpc.call
    const finish = () => emit({ kind: "notification", method: "turn/completed", params: { threadId: target.threadId, turn } })
    exchange("new")
    rpc.call = async (method, params) => {
      if (method === "thread/start") {
        if (mode === "enabled late") enable()
        if (mode === "off then on") {
          app.preferences.set({ key: "naming", revision: 1, enabled: false })
          app.preferences.set({ key: "naming", revision: 2, enabled: true })
        }
        return { thread: { ...thread, id: target.threadId, ephemeral: false, name: mode === "named" ? "Existing" : null,
          source: mode === "cli" ? "cli" : "appServer", parentThreadId: mode === "child" ? "parent" : null } }
      }
      if (method === "turn/start" && mode === "early") finish()
      if (method === "thread/name/set") {
        calls.push([method, params])
        thread.name = (params as { name: string }).name
        return {}
      }
      return call(method, params)
    }
    const result = await post({ projectId: target.projectId, opId: randomUUID(), text: "Check backup retention",
      ...(mode === "existing" && { threadId: target.threadId }) }, "/api/turns")
    expect(result.json().state).toBe("accepted")
    db.prepare("DELETE FROM sessions").run()
    finish()
    finish()
    await tick()
    if (mode === "early" || mode === "disconnected") {
      expect(sampled()).toEqual(["new"])
      expect(methods()).not.toContain("thread/unsubscribe")
      sample.resolve({ ...response(), sourceTurnId: "new" })
      await tick()
      expect(thread.name).toBe("Backup retention review")
      expect(methods().filter(m => m === "thread/unsubscribe")).toHaveLength(1)
    } else expect(sampled()).toEqual([])
  })

it.each(["expiry", "eviction", "registration", "external name", "manual rename", "runtime exit"])(
  "ends eligibility on %s before sampling", async reason => {
    const revision = enable()
    app.titles.enroll(target, rpc, revision)
    if (reason === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400000)
    if (reason === "eviction") {
      for (let i = 0; i < 256; i++) app.titles.enroll({ ...target, threadId: String(i) }, rpc, revision)
    }
    if (reason === "registration") db.prepare("UPDATE projects SET source=path||'/'").run()
    if (reason === "external name") emit({ kind: "notification", method: "thread/name/updated", params: target })
    if (reason === "manual rename") {
      await post({ ...target, name: "Mine", expectedName: "Mismatch" }, "/api/threads/rename")
    }
    if (reason === "runtime exit") emit({ kind: "exit" })
    await complete("last")
    expect(sampled()).toEqual([])
  })

it("cancels the automatic sample and gives a manual suggestion priority", async () => {
  app.titles.enroll(target, rpc, enable())
  await complete("last")
  const automatic = sample
  sample = Promise.withResolvers()
  sample.resolve(response('{"title":"Manually generated"}'))
  expect((await post(input())).json()).toEqual({ status: "suggested", title: "Manually generated" })
  expect(methods()).toContain("thread/sample/cancel")
  automatic.resolve(response())
  await complete("next")
  expect(sampled()).toEqual(["last", "last"])
  expect(writes()).toHaveLength(0)
})

it("cancels on withdrawal and never re-enrolls when switched back on", async () => {
  app.titles.enroll(target, rpc, enable())
  await complete("last")
  for (const enabled of [false, true]) {
    expect((await post({ key: "naming", revision: enabled ? 2 : 1, enabled }, "/api/preferences")).statusCode).toBe(200)
  }
  expect(methods()).toContain("thread/sample/cancel")
  sample.resolve(response())
  await complete("next")
  expect(sampled()).toEqual(["last"])
  expect(writes()).toHaveLength(0)
})

it.each(["turn", "worker", "name", "manual", "revision"])("rechecks %s inside the native rename queue", async reason => {
  app.titles.enroll(target, rpc, enable())
  const read = app.history.readName
  vi.spyOn(app.history, "readName").mockImplementationOnce(async (...args) => {
    const before = await read(...args)
    if (reason === "turn") turn.id = "newer"
    if (reason === "worker") vi.spyOn(app.agents, "busy").mockReturnValue(true)
    if (reason === "name") thread.name = "External"
    if (reason === "manual") void app.names.save({ ...target, name: "Mine", expectedName: "Changed" }, () => true)
    if (reason === "revision") app.preferences.set({ key: "naming", revision: 1, enabled: false })
    return before
  })
  sample.resolve(response())
  await complete("last")
  expect(app.history.readName).toHaveBeenCalled()
  expect(writes()).toHaveLength(0)
})

it("reconciles an uncertain native write without retry", async () => {
  app.titles.enroll(target, rpc, enable())
  sample.resolve(response())
  await complete("last")
  expect(methods().slice(methods().indexOf("thread/name/set") + 1)).toContain("thread/read")
  await complete("next")
  expect(sampled()).toEqual(["last"])
  expect(writes()).toHaveLength(1)
})

it("skips a busy native parent without losing the next opportunity", async () => {
  app.titles.enroll(target, rpc, enable())
  thread.status.type = "active"
  await complete("a")
  thread.status.type = "idle"
  await complete("b")
  expect(sampled()).toEqual(["b"])
  sample.resolve({ ...response('{"title":null}'), sourceTurnId: "b" })
  await tick()
})

it.each(["cli", "notLoaded"])("does not adopt an unexpected %s thread for automation", async reason => {
  app.titles.enroll(target, rpc, enable())
  if (reason === "cli") thread.source = "cli"
  else thread.status.type = "notLoaded"
  await complete("last")
  expect(methods()).not.toContain("thread/resume")
  expect(sampled()).toEqual([])
})

it("keeps a pending automatic result away from a new real turn", async () => {
  app.titles.enroll(target, rpc, enable())
  await complete("last")
  expect((await post({ ...target, opId: randomUUID(), text: "Continue" }, "/api/turns")).json().state).toBe("accepted")
  sample.resolve(response())
  await tick()
  expect(methods()).toContain("thread/sample/cancel")
  expect(writes()).toHaveLength(0)
  expect(methods()).not.toContain("thread/unsubscribe")
})

it("excludes failed, interrupted and steering events from the three successful exchanges", async () => {
  app.titles.enroll(target, rpc, enable())
  const call = rpc.call
  rpc.call = async (method, params) => {
    if (method === "turn/start") return { turn: { id: turn.id, status: "inProgress" } }
    if (method === "turn/steer") return { turnId: turn.id }
    return call(method, params)
  }
  for (const id of ["failed", "interrupted", "a", "b", "c", "d"]) {
    exchange(id)
    sample = Promise.withResolvers()
    sample.resolve({ ...response('{"title":null}'), sourceTurnId: id })
    const send = (expectedTurnId?: string) => post({ ...target, opId: randomUUID(), text: "Check backup retention", expectedTurnId }, "/api/turns")
    expect((await send()).json().state).toBe("accepted")
    if (id === "a") expect((await send(id)).json().state).toBe("accepted")
    if (id === "failed" || id === "interrupted") turn.status = id
    emit({ kind: "notification", method: "turn/completed", params: { threadId: target.threadId, turn } })
    await tick()
  }
  expect(sampled()).toEqual(["a", "b", "c"])
})

it("ignores conversational pleasantries even when they contain multiple words", async () => {
  app.titles.enroll(target, rpc, enable())
  await complete("a", "Hello, how are you?", "I am well, thanks!")
  await complete("b", "Thank you very much!", "You are welcome")
  await complete("c", "Review database backups", "Sure, I'll do that.")
  expect(sampled()).toEqual([])
})

it.each([
  ["Good afternoon!", "How can I help?"],
  ["Hello, good morning!", "We retain daily backups for thirty days."],
  ["Good afternoon!", "We retain daily backups for thirty days."],
  ["Review database backups", "How can I help?"],
  ["Review database backups", "Hello there! How may I assist you today?"],
  ["Can you help me?", "We retain daily backups for thirty days."],
  ["Guten Tag!", "Die Sicherungen bleiben dreißig Tage erhalten."],
  ["Controlla i backup", "Come posso aiutarti?"],
  ["检查备份保留策略", "有什么可以帮您的吗？"],
])("skips generic greetings or assistance without subject evidence (%#)", async (text, reply) => {
  app.titles.enroll(target, rpc, enable())
  await complete("weak", text, reply)
  expect(sampled()).toEqual([])
  sample.resolve({ ...response('{"title":null}'), sourceTurnId: "topic" })
  await complete("topic", "Buon pomeriggio, controlla i backup", "Le copie durano trenta giorni")
  expect(sampled()).toEqual(["topic"])
})

const predict = () => post({ ...input(), sourceTurnId: "last", revision: 1 }, "/api/threads/suggest-prompt")

it("requires a current opt-in and returns a private, source-bound suggestion without naming or sending", async () => {
  expect((await predict()).json().status).toBe("unavailable")
  app.preferences.set({ key: "predictions", enabled: true, model: "terra", revision: 0 })
  expect((await post({ ...input(), sourceTurnId: "other", revision: 1 }, "/api/threads/suggest-prompt")).json().status).toBe("stale")
  expect(methods()).not.toContain("thread/sample")
  sample.resolve(response('{"prompt":"Can you add a regression test?"}'))
  expect((await predict()).json()).toEqual({ status: "suggested", text: "Can you add a regression test?" })
  expect(calls).toContainEqual(["model/list", { modelProvider: "openai", cursor: null }])
  expect(calls).toContainEqual(["thread/sample", expect.objectContaining({ model: "terra", expectedTurnId: "last" })])
  expect(methods()).not.toContain("thread/name/set")
  expect(methods()).not.toContain("turn/start")
})

it("cancels a prediction on withdrawal and ignores late output", async () => {
  app.preferences.set({ key: "predictions", enabled: true, revision: 0 })
  const pending = predict()
  await vi.waitFor(() => expect(methods()).toContain("thread/sample"))
  await post({ key: "predictions", enabled: false, revision: 1 }, "/api/preferences")
  expect((await pending).json().status).toBe("stale")
  expect(calls).toContainEqual(["thread/sample/cancel", { requestId: 44 }])
  sample.resolve(response('{"prompt":"Late text"}'))
})

it("uses the chosen title model and refuses to substitute a missing model", async () => {
  app.preferences.set({ key: "naming", enabled: true, revision: 0, model: "missing" })
  expect((await post(input())).json().status).toBe("unavailable")
  expect(methods()).not.toContain("thread/sample")
  app.preferences.set({ key: "naming", enabled: true, revision: 1, model: "luna" })
  sample.resolve(response())
  expect((await post(input())).json().status).toBe("suggested")
  expect(calls).toContainEqual(["thread/sample", expect.objectContaining({ model: "luna" })])
})

it("rejects threads using another model provider before resuming them", async () => {
  Object.assign(thread, { modelProvider: "other" })
  sample.resolve(response())
  expect((await post(input())).json().status).not.toBe("suggested")
  expect(methods()).not.toContain("thread/resume")
})

it.each([undefined, async () => false])("fails closed if the subscription cannot be verified (%s)", async check => {
  rpc.checkSubscription = check
  sample.resolve(response())
  expect((await post(input())).json().status).toBe("unavailable")
  expect(methods()).not.toContain("thread/sample")
  expect(methods()).not.toContain("thread/resume")
})

it.each(['{"prompt":null,"prompt":"Override"}', '{"prompt":"password=1234"}', '{"prompt":"Ask","tool":true}'])(
  "discards unsafe or malformed predictions (%s)", async text => {
    app.preferences.set({ key: "predictions", enabled: true, revision: 0 })
    sample.resolve(response(text))
    expect((await predict()).json()).toEqual({ status: "unavailable" })
  })

it("rejects unknown model selections without updating the owner preference", async () => {
  const result = await post({ key: "naming", revision: 0, enabled: true, model: "missing" }, "/api/preferences")
  expect(result.statusCode).toBe(400)
  expect(app.preferences.get().naming).toEqual({ enabled: false, revision: 0 })
})

it("checks stored overrides on enable and permits only withdrawal without capability", async () => {
  app.preferences.set({ key: "predictions", model: "gone", revision: 0, enabled: false })
  const toggle = { key: "predictions", revision: 1, enabled: true }
  expect((await post(toggle, "/api/preferences")).statusCode).toBe(400)
  const list = await app.inject({ url: "/api/assistance/models", headers })
  expect(list.statusCode).toBe(200)
  expect(methods()).not.toContain("config/read")
  rpc.sample = undefined
  expect((await post({ ...toggle, enabled: false, model: "luna" }, "/api/preferences")).statusCode).toBe(409)
  expect((await post({ ...toggle, enabled: false }, "/api/preferences")).statusCode).toBe(200)
})

it("cancels a pending prediction on account change", async () => {
  app.preferences.set({ key: "predictions", enabled: true, revision: 0 })
  const pending = predict()
  await vi.waitFor(() => expect(methods()).toContain("thread/sample"))
  emit({ kind: "notification", method: "account/updated", params: {} })
  expect((await pending).json().status).toBe("stale")
  expect(methods()).toContain("thread/sample/cancel")
})
