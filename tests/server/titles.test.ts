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
let thread: { name: string | null; status: { type: string }; cwd: string }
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
  thread = { name: null, status: { type: "notLoaded" }, cwd: root }
  turn = { id: "last", status: "completed", items: [] }
  rpc = {
    generation: "test",
    sample(params) {
      calls.push(["thread/sample", params])
      return { id: 44, result: sample.promise }
    },
    async call(method, params) {
      calls.push([method, params])
      if (method === "thread/resume") thread.status.type = "idle"
      const native = { ...thread, id: "old", source: "cli", updatedAt: 1, ephemeral: false, preview: "First message" }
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
  ...["   ", "Multi\nline", "Hidden\u202econtrol", "a\u2028b", "<b>Backup</b>", "**Backup**",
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
