import { createHash, randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import WebSocket from "ws"
import { buildApp } from "../../src/server/app.js"
import { Runtime, type Frame, type Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { runOwner } from "../../src/server/owner.js"
import { openStore } from "../../src/server/store.js"
import type { Target, Turn } from "../../src/shared/api.js"
import type { Envelope, Snapshot } from "../../src/shared/events.js"

const origin = "https://example.test"
let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let address: string
let rpc: Rpc | null
let child: Rpc & { killCount: number }
let emit: (frame: Frame) => void
let a: Target, b: Target, c: Target
let turnId: string
let early: boolean
let headers: ReturnType<typeof session>

function session() {
  const token = randomBytes(32).toString("base64url")
  const digest = (s: string) => createHash("sha256").update(s).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(randomUUID(), digest(token), Date.now() + 60000)
  return { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
}

function notify(method: string, params: object) {
  emit({ kind: "notification", method, params })
}
const delta = (text: string, threadId = a.threadId) => notify("item/agentMessage/delta", { threadId, turnId, itemId: "msg", delta: text })
const complete = (status = "completed") => notify("turn/completed", { threadId: a.threadId, turn: { id: turnId, status, items: [] } })
function ask(method = "item/fileChange/requestApproval") {
  emit({ kind: "request", method, id: 1, params: { threadId: a.threadId, turnId, itemId: "file", startedAtMs: 1 } })
}
function missingList(id = 1) {
  emit({ kind: "request", method: "item/commandExecution/requestApproval", id, params: {
    threadId: a.threadId, turnId, itemId: "private-sentinel", startedAtMs: 1, command: "private-sentinel",
  } })
}
async function postDismiss(payload: object, h = headers) {
  return (await app.inject({ url: "/api/notices/dismiss", method: "POST", headers: h, payload })).statusCode
}
async function submit(target = a) {
  expect(await app.turns.submit({ ...target, text: "start", opId: randomUUID() })).toMatchObject({ state: "accepted" })
}
async function snapshot(target = a): Promise<Snapshot> {
  const response = await app.inject({ url: "/api/snapshot", query: target, headers })
  expect(response.statusCode).toBe(200)
  return response.json()
}
function socket(h = headers, path = "/api/live") {
  return new WebSocket(address + path, { origin: h.origin, headers: { cookie: h.cookie } })
}
async function connect(h = headers) {
  const ws = socket(h)
  const frames: Envelope[] = []
  ws.on("message", data => frames.push(JSON.parse(data.toString())))
  await once(ws, "open")
  return { ws, frames, get closed() { return ws.readyState === WebSocket.CLOSED } }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-live-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  const listeners = new Set<(frame: Frame, rpc: Rpc) => void>()
  vi.spyOn(Runtime.prototype, "onFrame").mockImplementation(fn => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  })
  emit = frame => listeners.forEach(fn => fn(frame, child))
  turnId = "one"
  early = false
  const other = join(root, "other")
  mkdirSync(other)
  const thread = (id: string) => ({ id, source: "cli", cwd: id === "c" ? other : root, updatedAt: 1,
    ephemeral: false, status: { type: "idle" }, name: null, preview: id })
  child = {
    generation: "test", killCount: 0,
    async call(method, params) {
      const p = params as { threadId: string; includedThreadIds?: string[] }
      if (method === "thread/list") return { data: (p.includedThreadIds ?? ["a", "b", "c"]).map(thread) }
      if (method === "thread/turns/list") return { data: [] }
      if (method === "thread/unsubscribe") return { status: "unsubscribed" }
      if (method === "turn/start") {
        if (early) complete()
        return { turn: { id: turnId, status: "inProgress" } }
      }
      return { thread: thread(p.threadId) }
    },
    reply() {}, replyError() {}, onFrame: () => () => {}, async close() { this.killCount++ },
  }
  rpc = child
  app = buildApp(config, db)
  vi.spyOn(app.runtime, "current", "get").mockImplementation(() => rpc)
  vi.spyOn(app.runtime, "status", "get").mockImplementation(() => ({
    generation: rpc?.generation ?? null, message: rpc ? "Connected" : "Lost",
  }))
  const owner = app.projects.forSession("owner")
  a = { projectId: (await owner.register("A", await owner.preview(root, false))).id, threadId: "a" }
  b = { ...a, threadId: "b" }
  c = { projectId: (await owner.register("C", await owner.preview(other, false))).id, threadId: "c" }
  headers = session()
  address = (await app.listen({ host: "127.0.0.1", port: 0 })).replace(/^http/, "ws")
})

afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("requires the exact origin, path and an unexpired session on upgrade", async () => {
  async function rejected(h = headers, path?: string) {
    const ws = socket(h, path)
    const [, response] = await once(ws, "unexpected-response")
    response.resume()
    return response.statusCode
  }
  expect(await rejected({ ...headers, origin: origin + ".evil" })).toBe(403)
  expect(await rejected(headers, "/api/live?secret")).toBe(404)
  db.exec("UPDATE sessions SET expires_at = 0")
  expect(await rejected()).toBe(401)
})

it("stops delivery to revoked sockets before the next broadcast", async () => {
  await submit()
  const desktop = await connect()
  const phone = await connect(session())
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} })
  const output = Object.assign(new PassThrough(), { isTTY: true })
  output.on("data", () => queueMicrotask(() => input.write("new password\n")))
  await runOwner(["password"], db, { input, output })
  delta("still running")
  ask()
  await vi.waitFor(() => expect(desktop.closed && phone.closed).toBe(true))
  const revoked = { framesAfterReset: [...desktop.frames, ...phone.frames], closed: desktop.closed && phone.closed }
  headers = session()
  async function afterReopen() {
    const state = await snapshot()
    return { partial: state.partials[0].turn.items.find(item => item.id === "msg")?.text, pendingCount: state.pending.length }
  }
  expect(revoked.framesAfterReset).toHaveLength(0)
  expect(revoked.closed).toBe(true)
  expect(child.killCount).toBe(0)
  expect(await afterReopen()).toMatchObject({partial:"still running",pendingCount:1})
})

it("disconnects idle clients after external revocation and rejects client commands", async () => {
  const idle = await connect()
  const other = await connect()
  other.ws.send("{}")
  await vi.waitFor(() => expect(other.closed).toBe(true))
  expect(idle.closed).toBe(false)
  db.exec("DELETE FROM sessions")
  await vi.waitFor(() => expect(idle.closed).toBe(true), { timeout: 2500 })
})

it("keeps activity independent across two active directories with no clients", async () => {
  await Promise.all([submit(), submit(c)])
  delta("alpha")
  delta("charlie", "c")
  expect((await snapshot()).warning).toBeNull()
  await submit(b)
  const state = await snapshot()
  expect(state.warning).toMatch(/another chat/i)
  expect(state.partials).toHaveLength(3)
  expect(JSON.stringify(state.turns)).not.toContain("charlie")
  expect((await snapshot(c)).warning).toBeNull()
  expect((await app.inject({ url: "/api/snapshot", headers, query: { ...c, threadId: "a" } })).statusCode).toBe(404)
})

it("replays events arriving during a slow snapshot without duplicating text or tool output", async () => {
  await submit()
  delta("hello")
  const loaded = Promise.withResolvers<{ items: Turn[]; next: null }>()
  const read = vi.spyOn(app.history, "read").mockReturnValueOnce(loaded.promise)
  const result = snapshot()
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  delta(" world")
  const context = { threadId: "a", turnId }
  notify("item/started", { ...context, item: { id: "cmd", type: "commandExecution", command: "echo", status: "inProgress" } })
  notify("item/commandExecution/outputDelta", { ...context, itemId: "cmd", delta: "one" })
  notify("item/commandExecution/outputDelta", { ...context, itemId: "cmd", delta: "two" })
  ask()
  loaded.resolve({ items: [{ id: turnId, state: "inProgress", items: [
    { id: "msg", type: "agentMessage", text: "hello world" },
    { id: "cmd", type: "commandExecution", text: "echo", output: "one" },
  ] }], next: null })
  const state = await result
  expect(state.turns.items[0].items.filter(i => i.id === "msg")).toEqual([{ id: "msg", type: "agentMessage", text: "hello world" }])
  expect(state.turns.items[0].items.find(i => i.id === "cmd")).toMatchObject({ output: "onetwo", text: "echo" })
  expect(state.pending[0].token).toBeTruthy()
  expect(state.seq).toBe((await snapshot()).seq)
})

it("retries after bounded replay overflows and after a generation switch", async () => {
  await submit()
  const read = vi.spyOn(app.history, "read").mockImplementationOnce(async () => {
    for (let i = 0; i < 1100; i++) delta("!")
    return { items: [], next: null }
  }).mockImplementationOnce(async () => {
    rpc = { ...child, generation: "new" }
    emit({ kind: "exit" })
    throw new Error("old child")
  })
  expect(await snapshot()).toMatchObject({ generation: "new" })
  expect(read.mock.calls.length).toBeGreaterThanOrEqual(3)
})

it("acknowledges only the named completion across devices when read markers race", async () => {
  await submit()
  const phone = await connect()
  const read = (id: string) => app.inject({ url: "/api/read", method: "POST", headers, payload: { ...a, turnId: id } })
  complete()
  expect((await read("one")).statusCode).toBe(204)
  turnId = "two"
  await submit()
  complete()
  expect((await read("one")).statusCode).toBe(409)
  expect((await snapshot()).summaries.find(s => s.threadId === "a")).toMatchObject({ unread: true, turnId })
  expect((await read("two")).statusCode).toBe(204)
  expect((await snapshot()).summaries.find(s => s.threadId === "a")?.unread).toBe(false)
  await vi.waitFor(() => expect(phone.frames.at(-1)?.change).toMatchObject({ type: "read", turnId }))
  expect(phone.frames.map(f => f.seq)).toEqual(phone.frames.map((_, i) => phone.frames[0].seq + i))
})

it("dismisses exactly one retained warning across sessions", async () => {
  const firstHeaders = session(), secondHeaders = session()
  const devices = [await connect(firstHeaders), await connect(secondHeaders)]
  const answer = vi.spyOn(child, "reply")
  const error = vi.spyOn(child, "replyError")
  await submit()
  missingList()
  complete()
  const initial = await snapshot()
  expect(JSON.stringify(initial.notices)).not.toContain("private-sentinel")
  expect(initial.notices).toMatchObject([{ id: expect.any(String), target: a, turnId, reason: "missingChoices", dismissed: false }])
  const { id, target } = initial.notices[0]
  const dismiss = (h: typeof headers) => postDismiss({ id, target }, h)
  expect(await Promise.all([dismiss(firstHeaders), dismiss(secondHeaders)])).toEqual([204, 204])
  expect((await snapshot()).notices).toEqual([{ ...initial.notices[0], dismissed: true }])
  expect((await snapshot()).unread).toEqual(initial.unread)
  expect(initial.unread).toEqual([{ ...a, turnId }])
  const after = await snapshot()
  expect(after.seq).toBe(initial.seq + 1)
  for (const device of devices) {
    await vi.waitFor(() => expect(device.frames.at(-1)?.seq).toBe(after.seq))
    expect(device.frames.filter(f => f.change.type === "noticeDismissed").map(f => f.change)).toEqual([{ type: "noticeDismissed", id }])
    expect(JSON.stringify(device.frames)).not.toContain("private-sentinel")
  }
  expect(error).toHaveBeenCalledOnce()
  expect(answer).not.toHaveBeenCalled()
})

it("checks dismissal security, exact targets and registration even offline", async () => {
  await submit()
  missingList()
  complete()
  app.live.read(a, turnId)
  const initial = await snapshot()
  expect(initial.notices[0].dismissed).toBe(false)
  const id = initial.notices[0].id
  const input = { id, target: a }
  expect(await postDismiss(input, { ...headers, cookie: "" })).toBe(401)
  expect(await postDismiss(input, { ...headers, origin: origin + ".evil" })).toBe(403)
  expect(await postDismiss(input, { ...headers, "x-csrf-token": "invalid" })).toBe(403)
  for (const body of [{ id }, { id: "invalid", target: a }, { ...input, extra: true }, { id, target: { ...a, extra: true } }]) {
    expect(await postDismiss(body)).toBe(400)
  }
  for (const target of [null, b, { ...a, projectId: c.projectId }]) expect(await postDismiss({ id, target })).toBe(409)
  expect(await postDismiss({ ...input, id: randomUUID() })).toBe(409)
  rpc = null
  emit({ kind: "exit" })
  const projects = app.projects.list()
  const list = vi.spyOn(app.projects, "list").mockReturnValueOnce([])
  expect(await postDismiss(input)).toBe(409)
  list.mockReturnValue(projects.map(p => ({ ...p, available: false })))
  expect((await app.live.snapshot()).notices).toEqual(initial.notices)
  expect(await postDismiss(input)).toBe(204)
  expect((await app.live.snapshot()).notices[0].dismissed).toBe(true)
})

it("replays overflow and dismissal during a slow snapshot without clearing a newer count", async () => {
  await submit()
  const loaded = Promise.withResolvers<{ items: Turn[]; next: null }>()
  const read = vi.spyOn(app.history, "read").mockReturnValueOnce(loaded.promise)
  const result = snapshot()
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  for (let id = 1; id <= 65; id++) missingList(id)
  const stale = (await snapshot()).notices[0]
  expect(stale).toMatchObject({ reason: "overflow", count: 2 })
  missingList(66)
  expect(await postDismiss({ id: stale.id, target: null })).toBe(409)
  const summary = (await snapshot()).notices[0]
  expect(summary).toMatchObject({ count: 3, dismissed: false })
  expect(await postDismiss({ id: summary.id, target: a })).toBe(409)
  expect(await postDismiss({ id: summary.id, target: null })).toBe(204)
  loaded.resolve({ items: [], next: null })
  const replay = await result
  expect(replay.notices[0]).toEqual({ ...summary, dismissed: true })
  expect(replay.notices).toEqual((await snapshot()).notices)
})

it("keeps notices on child replacement but starts a fresh service without them", async () => {
  await submit()
  missingList()
  complete()
  const initial = await snapshot()
  expect(initial.notices).toHaveLength(1)
  rpc = { ...child, generation: "next" }
  emit({ kind: "exit" })
  expect((await snapshot()).notices).toEqual(initial.notices)
  await app.close()
  app = buildApp(readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") }), db)
  expect((await app.live.snapshot()).notices).toEqual([])
  expect(await postDismiss({ id: initial.notices[0].id, target: a })).toBe(409)
})

it("keeps early terminal states and unsupported explanations after release", async () => {
  early = true
  await submit()
  expect((await snapshot()).turns.items[0].state).toBe("completed")
  early = false
  turnId = "two"
  await submit()
  ask("unsupported")
  complete("failed")
  const state = await snapshot()
  expect(state.notices[0]).toMatchObject({ reason: "unsupportedRequest", target: a, turnId })
  expect(state.turns.items[0].state).toBe("failed")
})

it("invalidates requests and marks active work unknown on server exit", async () => {
  await submit()
  delta("last output")
  ask()
  rpc = null
  emit({ kind: "exit" })
  const state = (await app.inject({ url: "/api/snapshot", headers })).json<Snapshot>()
  expect(state.pending).toEqual([])
  expect(state.summaries[0].state).toBe("unknown")
  expect(state.runtime.generation).toBeNull()
  expect(state.partials[0].turn.items.at(-1)?.text).toBe("last output")
})

it("disconnects a reader over the queue limit and lets it resync", async () => {
  await submit()
  const slow = await connect()
  const fast = await connect()
  vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockReturnValueOnce(3 * 1024 * 1024)
  delta("after backpressure")
  await vi.waitFor(() => expect(slow.closed).toBe(true))
  expect(fast.frames.at(-1)?.change).toMatchObject({ type: "delta", offset: 0, delta: "after backpressure" })
  expect((await snapshot()).turns.items[0].items.at(-1)?.text).toBe("after backpressure")
})

it("applies request resolutions by token and streams retry activity without re-opening a completed turn", async () => {
  await submit()
  const device = await connect()
  const initial = await snapshot()
  ask()
  notify("serverRequest/resolved", { threadId: "a", requestId: 1 })
  ask()
  notify("error", { threadId: "a", turnId, error: { message: "Temporarily unavailable" }, willRetry: true })
  notify("item/mcpToolCall/progress", { threadId: "a", turnId, itemId: "tool", message: "Checking" })
  const current = await snapshot()
  await vi.waitFor(() => expect(device.frames.at(-1)?.seq).toBe(current.seq))
  const { envelopeSchema, applyEnvelope } = await import("../../src/shared/events.js")
  const replayed = device.frames.map(f => envelopeSchema.parse(f)).reduce(applyEnvelope, initial)
  expect(replayed.pending).toEqual(current.pending)
  expect(replayed.pending).toHaveLength(1)
  expect(replayed.turns).toEqual(current.turns)
  expect(JSON.stringify(replayed.turns)).toContain("Temporarily unavailable")
  expect(JSON.stringify(replayed.turns)).toContain("Checking")
  complete()
  delta("late")
  const result = await snapshot()
  expect(result.pending).toEqual([])
  expect(result.turns.items[0].state).toBe("completed")
  expect(JSON.stringify(result.turns)).not.toContain("late")
})

it("reconciles an unknown outcome with a later durable completion", async () => {
  await submit()
  rpc = null
  emit({ kind: "exit" })
  rpc = { ...child, generation: "restarted" }
  vi.spyOn(app.history, "read").mockResolvedValueOnce({
    items: [{ id: turnId, state: "completed", items: [{ id: "final", type: "agentMessage", text: "done" }] }], next: null,
  })
  const result = await snapshot()
  expect(result.summaries.find(s => s.threadId === "a")?.state).toBe("completed")
  expect(result.turns.items[0].state).toBe("completed")
})

it("uses native user IDs once supplied and rejects malformed snapshot and marker inputs", async () => {
  await submit()
  notify("item/completed", { threadId: "a", turnId,
    item: { id: "user", type: "userMessage", content: [{ type: "text", text: "start" }] } })
  expect((await snapshot()).turns.items[0].items.map(i => i.id)).toEqual(["user"])
  expect((await app.inject({ url: "/api/snapshot", headers, query: { threadId: "a" } })).statusCode).toBe(400)
  expect((await app.inject({ url: "/api/read", headers, method: "POST", payload: a })).statusCode).toBe(400)
})

it("broadcasts project changes, drops removed registrations and checks offline targets", async () => {
  await submit()
  complete()
  const device = await connect()
  const url = "/api/projects/" + a.projectId
  expect((await app.inject({ url, method: "PATCH", headers, payload: { name: "Renamed" } })).statusCode).toBe(200)
  await vi.waitFor(() => expect(device.frames.at(-1)?.change).toMatchObject({
    type: "projects", projects: [expect.objectContaining({ name: "Renamed" }), expect.anything()],
  }))
  expect((await app.inject({ url, method: "DELETE", headers })).statusCode).toBe(204)
  rpc = null
  emit({ kind: "exit" })
  const stale = await app.inject({ url: "/api/snapshot", headers, query: { ...c, threadId: "a" } })
  expect(stale.statusCode).toBe(503)
  const state = await app.live.snapshot()
  expect(state.partials).toHaveLength(0)
  expect(state.summaries).toHaveLength(0)
})

it("shows an accepted first send while Codex is still indexing its thread", async () => {
  const call = child.call.bind(child)
  vi.spyOn(child, "call").mockImplementation(async (method, params) => {
    if (method === "thread/start") return { thread: { id: "a", cwd: root } }
    if (method === "thread/list") return { data: [] }
    return call(method, params)
  })
  const response = await app.inject({ url: "/api/turns", method: "POST", headers,
    payload: { projectId: a.projectId, opId: randomUUID(), text: "Start now" } })
  expect(response.json()).toMatchObject({ state: "accepted", threadId: "a" })
  delta("progress")
  const state = await snapshot()
  expect(state.turns.items[0].items.map(i => i.text)).toEqual(["Start now", "progress"])
  expect((await app.inject({ url: "/api/snapshot", headers, query: { ...c, threadId: "a" } })).statusCode).toBe(404)
})

it("normalizes public activity summaries without leaking private reasoning or losing completion", async () => {
  await submit()
  const item = { id: "summary", type: "reasoning", summary: ["Checking tests"], content: ["private content"] }
  notify("item/completed", { threadId: "a", turnId, item })
  notify("turn/completed", { threadId: "a", turn: { id: turnId, status: "completed", items: [item] } })
  const state = await snapshot()
  expect(state.turns.items[0].state).toBe("completed")
  expect(state.turns.items[0].items.at(-1)?.text).toBe("Checking tests")
  expect(JSON.stringify(state)).not.toContain("private content")
})

it.each([1, 20])("defers to native history after a CLI handoff with %i newer turns", async count => {
  await submit()
  complete()
  const call = child.call.bind(child)
  const updatedAt = Math.ceil(Date.now() / 1000) + 60
  const pwa = { id: turnId, status: "completed", items: [] }
  const newer = Array.from({ length: count }, (_, n) => ({ ...pwa, id: "cli-" + n }))
  vi.spyOn(child, "call").mockImplementation(async (method, params) => {
    if (method === "thread/list") return { data: [{ id: "a", source: "cli", cwd: root, updatedAt,
      ephemeral: false, status: { type: "idle" }, preview: "Renamed in CLI" }] }
    if (method === "thread/turns/list") {
      if ((params as { cursor: string }).cursor) return { data: [pwa] }
      return count === 20 ? { data: newer, nextCursor: "older" } : { data: [...newer, pwa] }
    }
    return call(method, params)
  })
  const result = await snapshot()
  expect(result.turns.items[0].id).toBe("cli-0")
  expect(result.summaries[0]).toMatchObject({ title: "Renamed in CLI", state: "idle", updatedAt: updatedAt * 1000 })
  expect(result.partials).toHaveLength(0)
  const turns = [...result.turns.items]
  if (count === 20) {
    expect(result.turns.next).toBeTruthy()
    turns.push(...(await app.history.read(a, result.turns.next!)).items)
  }
  expect(turns.filter(t => t.id === turnId)).toHaveLength(1)
})

it("keeps the previous unread completion separate from a second start until acknowledged", async () => {
  await submit()
  complete()
  const initial = await snapshot()
  const device = await connect()
  turnId = "two"
  await submit()
  delta("new output")
  const active = await snapshot()
  const { applyEnvelope } = await import("../../src/shared/events.js")
  await vi.waitFor(() => expect(device.frames.at(-1)?.seq).toBe(active.seq))
  for (const state of [active, device.frames.reduce(applyEnvelope, initial)]) {
    expect(state.summaries.find(s => s.threadId === "a")).toMatchObject({
      state: "active", turnId: "two", unread: true, unreadTurnId: "one",
    })
  }
  app.live.read(a, "one")
  const read = await snapshot()
  await vi.waitFor(() => expect(device.frames.at(-1)?.seq).toBe(read.seq))
  for (const state of [read, device.frames.reduce(applyEnvelope, initial)]) {
    const row = state.summaries.find(s => s.threadId === "a")
    expect(row).toMatchObject({ turnId: "two", unread: false })
    expect(row?.unreadTurnId).toBeUndefined()
  }
})

it("retires durable terminal overlays and limits inactive summaries to the native page", async () => {
  for (let i = 0; i < 30; i++) {
    app.live.publish({ type: "turn", target: { ...a, threadId: "thread-" + i },
      turn: { id: "done", state: "completed", items: [] }, updatedAt: 1000 })
  }
  vi.spyOn(app.history, "list").mockImplementation(async projectId => projectId === a.projectId ? {
    items: [{ ...a, threadId: "thread-29", title: "Last chat", state: "idle", updatedAt: 2000 }], next: "older",
  } : { items: [], next: null })
  const result = await app.live.snapshot()
  expect(result.summaries.map(s => s.threadId)).toEqual(["thread-29"])
  expect(result.partials).toHaveLength(0)
  expect(result.next[a.projectId]).toBe("older")
  rpc = null
  emit({ kind: "exit" })
  expect((await app.live.snapshot()).summaries).toHaveLength(0)
})

it("prefers an unselected native CLI summary from the same second as a cached completion", async () => {
  app.live.publish({ type: "turn", target: a, turn: { id: turnId, state: "completed", items: [] }, updatedAt: 1899 })
  const native = { ...a, title: "Later CLI turn", state: "idle" as const, updatedAt: 1000 }
  vi.spyOn(app.history, "list").mockImplementation(async id => ({
    items: id === a.projectId ? [native] : [], next: null,
  }))
  const result = await snapshot(b)
  expect(result.summaries.find(s => s.threadId === a.threadId)).toMatchObject({
    ...native, unread: true, unreadTurnId: turnId,
  })
})

it.each(["older", "newer"])("keeps a selected completion outside a sidebar page of %s threads", async age => {
  await submit()
  delta("final output")
  complete()
  const updatedAt = age === "older" ? 1000 : Math.ceil(Date.now() / 1000) * 1000 + 1000
  vi.spyOn(app.history, "list").mockImplementation(async id => id === a.projectId ? {
    items: [{ ...b, title: "Another chat", state: "idle", updatedAt }], next: "older",
  } : { items: [], next: null })
  vi.spyOn(app.history, "read").mockResolvedValue({
    items: [{ id: turnId, state: "inProgress", items: [] }], next: "earlier-turns",
  })
  const sidebar = await app.live.snapshot()
  expect(sidebar.summaries.map(s => s.threadId)).toEqual(["b"])
  for (const result of [await snapshot(), await snapshot()]) {
    expect(result.turns.items[0].state).toBe("completed")
    expect(result.turns.items[0].items.at(-1)?.text).toBe("final output")
    expect(result.next[a.projectId]).toBe("older")
    expect(result.summaries.map(s => s.threadId)).toEqual(["b"])
  }
})

it("keeps the first completion when native history is empty in the same second", async () => {
  app.live.publish({ type: "turn", target: a, updatedAt: 1899, turn: {
    id: turnId, state: "completed", items: [{ id: "final", type: "agentMessage", text: "done" }],
  } })
  expect((await app.live.snapshot()).summaries.find(s => s.threadId === a.threadId)?.updatedAt).toBe(1000)
  for (const result of [await snapshot(), await snapshot()]) {
    expect(result.turns.items[0]).toMatchObject({ id: turnId, state: "completed", items: [{ text: "done" }] })
  }
})

it("keeps off-page completion IDs through refresh, a live handoff and a read on another device", async () => {
  vi.spyOn(app.history, "list").mockImplementation(async id => id === a.projectId ? {
    items: [{ ...b, title: "Another chat", state: "idle", updatedAt: 1000 }], next: "older",
  } : { items: [], next: null })
  await submit()
  complete()
  const initial = await snapshot()
  expect(initial.summaries.map(row => row.threadId)).toEqual(["b"])
  expect(initial.unread).toEqual([{ ...a, turnId: "one" }])
  expect((await app.live.snapshot()).unread).toEqual(initial.unread)
  const phone = await connect()
  const { applyEnvelope } = await import("../../src/shared/events.js")
  turnId = "two"
  await submit()
  complete()
  const newer = await snapshot()
  await vi.waitFor(() => expect(phone.frames.at(-1)?.seq).toBe(newer.seq))
  for (const result of [newer, phone.frames.reduce(applyEnvelope, initial)]) {
    expect(result.unread).toEqual([{ ...a, turnId: "two" }])
  }
  expect((await app.inject({ url: "/api/read", method: "POST", headers: session(),
    payload: { ...a, turnId: "two" } })).statusCode).toBe(204)
  const read = await snapshot()
  await vi.waitFor(() => expect(phone.frames.at(-1)?.seq).toBe(read.seq))
  for (const result of [read, phone.frames.reduce(applyEnvelope, initial)]) {
    expect(result.unread).toEqual([])
  }
})

it("keeps the latest file approval paths on reconnect and discards native diffs", async () => {
  await submit()
  const context = { threadId: a.threadId, turnId }
  const file = (path: string, type: string, move_path?: string) => ({ path, kind: { type, move_path }, diff: "private diff" })
  notify("item/started", { ...context, item: { id: "file", type: "fileChange", status: "inProgress",
    changes: [file("one", "add"), file("gone", "delete")] } })
  ask()
  const initial = await snapshot()
  expect(initial.turns.items[0].items.find(i => i.id === "file")?.text).toBe("Add one\nDelete gone")
  notify("item/fileChange/patchUpdated", { ...context, itemId: "file",
    changes: [file("one", "add"), file("old", "update", "new"), file("two", "update"), file("removed", "delete")] })
  const fresh = await snapshot()
  expect(fresh.pending).toMatchObject([{ kind: "file", scope: { itemId: "file" } }])
  expect(fresh.turns.items[0].items.find(i => i.id === "file")?.status).toBe("inProgress")
  expect(fresh.turns.items[0].items.find(i => i.id === "file")?.text).toBe("Add one\nMove old → new\nUpdate two\nDelete removed")
  expect(JSON.stringify(fresh)).not.toContain("private diff")
  notify("item/fileChange/patchUpdated", { ...context, itemId: "file", changes: [file("one", "add")] })
  expect((await snapshot()).turns.items[0].items.find(i => i.id === "file")?.text).toBe("Add one")
})

it("hydrates an off-page selection and verifies idle invalidations", async () => {
  const phone = await connect()
  let name: string | null = null
  const call = child.call
  vi.spyOn(child, "call").mockImplementation(async (method, params) => {
    const p = params as { threadId: string; includedThreadIds?: string[] }
    if (method === "thread/list" && !p.includedThreadIds) return { data: [] }
    if (method === "thread/read") return { thread: { id: p.threadId, source: "cli", cwd: root,
      updatedAt: 1, ephemeral: false, status: { type: "idle" }, preview: "Fallback", name } }
    return call(method, params)
  })
  const before = await snapshot()
  expect(before.summaries).toEqual([])
  expect(before.selectedName).toEqual({ ...a, nativeName: null, title: "Fallback" })
  name = "Verified"
  notify("thread/name/updated", { threadId: "a", threadName: "Stale" })
  notify("thread/name/updated", { threadId: "a" })
  await vi.waitFor(() => expect(phone.frames.at(-1)?.change).toEqual({
    type: "name", value: { ...a, title: "Verified", nativeName: "Verified" },
  }))
  expect((await snapshot()).selectedName?.title).toBe("Verified")
})

it("applies a buffered rename to both selection and row while history is loading", async () => {
  const hold = Promise.withResolvers<{ items: Turn[]; next: null }>()
  const read = vi.spyOn(app.history, "read").mockReturnValueOnce(hold.promise)
  const pending = snapshot()
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  const value = { ...a, title: "New", nativeName: "New" }
  app.live.publish({ type: "name", value })
  hold.resolve({ items: [], next: null })
  const result = await pending
  expect(result.selectedName).toEqual(value)
  expect(result.summaries.find(s => s.threadId === "a")?.title).toBe("New")
})

it("never publishes an obsolete save verification after a newer notification", async () => {
  const hold = Promise.withResolvers<void>()
  const publish = vi.spyOn(app.live, "publish")
  const read = vi.spyOn(app.history, "readName").mockResolvedValueOnce({ ...a, title: "a", nativeName: null })
    .mockImplementationOnce(async () => { await hold.promise; return { ...a, title: "A", nativeName: "A" } })
    .mockResolvedValue({ ...a, title: "B", nativeName: "B" })
  const pending = app.inject({ method: "POST", url: "/api/threads/rename", headers,
    payload: { ...a, expectedName: null, name: "A" } }).then(r => r)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  notify("thread/name/updated", { threadId: "a" })
  await vi.waitFor(() => expect(publish).toHaveBeenCalled())
  hold.resolve()
  await pending
  expect(publish.mock.calls.at(-1)?.[0]).toMatchObject({ type: "name", value: { title: "B" } })
})

it("drops a name notification in flight when the child is replaced", async () => {
  const hold = Promise.withResolvers<void>()
  const publish = vi.spyOn(app.live, "publish")
  const read = vi.spyOn(app.history, "readName").mockImplementation(async () => {
    await hold.promise
    return { ...a, nativeName: "stale", title: "stale" }
  })
  notify("thread/name/updated", { threadId: "a" })
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  rpc = { ...child, generation: "next" }
  hold.resolve()
  await new Promise(resolve => setImmediate(resolve))
  expect(publish).not.toHaveBeenCalled()
})

it("reconciles an invalidation burst beyond the parallel refresh cap", async () => {
  const publish = vi.spyOn(app.live, "publish")
  for (let i = 0; i < 33; i++) notify("thread/name/updated", { threadId: "row" + i })
  await vi.waitFor(() => expect(publish.mock.calls.some(([event]) =>
    event.type === "name" && event.value.threadId === "row32")).toBe(true))
})

it("keeps snapshots and answers independent of an authenticated usage read", async () => {
  const gate = Promise.withResolvers<unknown>()
  const started = Promise.withResolvers<void>()
  const call = child.call.bind(child)
  vi.spyOn(child, "call").mockImplementation(async (m, p) => {
    if (m === "account/rateLimits/read") { started.resolve(); return gate.promise }
    return call(m, p)
  })
  const read = (payload: object) => app.inject({ method: "POST", url: "/api/usage", headers, payload })
  expect((await read({ reason: "manual", accountId: "private" })).statusCode).toBe(400)
  const pending = read({ reason: "connect" }).then(r => r.statusCode)
  await started.promise
  await submit()
  ask()
  const state = await snapshot()
  expect(state.usage?.status).toBe("loading")
  const { generation, requestId, token } = state.pending[0]
  const key = { ...a, generation, requestId, token }
  const answer = await app.inject({ method: "POST", url: "/api/answers", headers,
    payload: { key, decision: { action: "decline" } } })
  expect(answer.statusCode).toBe(200)
  db.exec("DELETE FROM sessions")
  gate.resolve({})
  expect(await pending).toBe(401)
})

it("guards installation endpoints and discards plugin data on account cutover", async () => {
  const url = "/api/plugins/installed"
  expect((await app.inject({ url: "/api/about" })).statusCode).toBe(401)
  const about = await app.inject({ url: "/api/about", headers })
  expect(about.json()).toEqual({ webVersion: expect.any(String), cliVersion: null })
  expect((await app.inject({ method: "POST", url, headers, payload: { cwds: ["/private"] } })).statusCode).toBe(400)
  const gate = Promise.withResolvers<unknown>()
  const started = Promise.withResolvers<void>()
  vi.spyOn(child, "call").mockImplementation(async m => {
    if (m === "plugin/installed") started.resolve()
    return gate.promise
  })
  const pending = app.inject({ method: "POST", url, headers, payload: {} }).then(r => r.json())
  await started.promise
  notify("account/updated", {})
  gate.resolve({ marketplaces: [{ name: "market", plugins: [{ id: "p", installed: true, name: "secret" }] }] })
  expect(await pending).toEqual({ status: "failed", rows: [] })
})

it("drops a prior child’s pending inventory and About version on replacement", async () => {
  const about = async () => (await app.inject({ url: "/api/about", headers })).json().cliVersion
  const gate = Promise.withResolvers<unknown>()
  const started = Promise.withResolvers<void>()
  Object.assign(child, { cliVersion: "0.172.0" })
  expect(await about()).toBe("0.172.0")
  vi.spyOn(child, "call").mockImplementation(async () => { started.resolve(); return gate.promise })
  const pending = app.inject({ method: "POST", url: "/api/plugins/installed", headers, payload: {} }).then(r => r.json())
  await started.promise
  rpc = null
  emit({ kind: "exit" })
  expect(await about()).toBeNull()
  rpc = { ...child, generation: "replaced", cliVersion: null }
  gate.resolve({ marketplaces: [] })
  expect(await pending).toEqual({ status: "failed", rows: [] })
  expect(await about()).toBeNull()
})

function delegate(start?: () => unknown) {
  const call = child.call.bind(child)
  vi.spyOn(child, "call").mockImplementation(async (method, params) => {
    if (method === "turn/start" && start) return start()
    if (method !== "thread/read") return call(method, params)
    const { threadId: id } = params as { threadId: string }
    const parent = id === "leaf" ? "branch" : id === "branch" ? a.threadId : null
    return { thread: { id, sessionId: "shared", cwd: root, parentThreadId: parent,
      source: parent ? { subAgent: { thread_spawn: { parent_thread_id: parent, depth: id === "leaf" ? 2 : 1 } } } : "cli",
      agentNickname: "Atlas", agentRole: "reviewer", ephemeral: false, status: { type: "idle" }, updatedAt: 1, preview: id } }
  })
  if (!start) spawnWorkers()
}

function spawnWorkers() {
  for (const [threadId, id, parentTurn] of [[a.threadId, "branch", turnId], ["branch", "leaf", "branch-turn"]]) {
    notify("item/started", { threadId, turnId: parentTurn,
      item: { type: "subAgentActivity", kind: "started", agentThreadId: id } })
    notify("turn/started", { threadId: id, turn: { id: id + "-turn", status: "inProgress" } })
  }
  notify("turn/completed", { threadId: "branch", turn: { id: "branch-turn", status: "completed" } })
}
async function waitingLeaf() {
  await submit()
  delegate()
  emit({ kind: "request", method: "item/fileChange/requestApproval", id: 33,
    params: { threadId: "leaf", turnId: "leaf-turn", itemId: "file", startedAtMs: 1 } })
  await vi.waitFor(() => expect(app.requests.pending()).toHaveLength(1))
  return snapshot()
}

it("refreshes only matching worker file approvals on live devices and reconnect without another cue", async () => {
  const device = await connect()
  await submit()
  delegate()
  const scope = { threadId: "leaf", turnId: "leaf-turn", itemId: "file" }
  const file = (path: string, type: string) => ({ path, kind: { type }, diff: "private diff" })
  const add = file("one", "add")
  notify("item/started", { ...scope, item: { id: "file", type: "fileChange", changes: [add] } })
  emit({ kind: "request", method: "item/fileChange/requestApproval", id: 33, params: { ...scope, startedAtMs: 1 } })
  await vi.waitFor(() => expect(app.requests.pending()).toMatchObject([{ fileSummary: "Add one" }]))
  const initial = await snapshot()
  const [first] = initial.pending
  const patch = "item/fileChange/patchUpdated"
  for (const other of [{ itemId: "another" }, { turnId: "old" }, { threadId: "other" }]) {
    notify(patch, { ...scope, ...other, changes: [file("unrelated", "delete")] })
  }
  expect(app.requests.pending()[0].token).toBe(first.token)
  notify(patch, { ...scope, changes: [add, file("two", "delete")] })
  const fresh = await snapshot()
  expect(fresh.pending).toMatchObject([{ fileSummary: "Add one\nDelete two" }])
  expect(fresh.pending[0].token).not.toBe(first.token)
  expect(() => app.requests.assertPending(first, first.source!.agentToken)).toThrow(/expired/)
  expect(JSON.stringify(fresh)).not.toMatch(/unrelated|private diff/)
  const { applyEnvelope } = await import("../../src/shared/events.js")
  await vi.waitFor(() => expect(device.frames.at(-1)?.seq).toBe(fresh.seq))
  expect(device.frames.filter(f => f.seq > initial.seq).reduce(applyEnvelope, initial).pending).toEqual(fresh.pending)
  notify(patch, { ...scope, changes: [file("x".repeat(8192), "delete")] })
  const [last] = (await snapshot()).pending
  expect(last.token).not.toBe(fresh.pending[0].token)
  expect(last).not.toHaveProperty("fileSummary")
  expect(await cues(device)).toHaveLength(1)
})

it("retains a waiting grandchild across unsubscribe and a second parent turn", async () => {
  const before = await waitingLeaf()
  complete("interrupted")
  expect((await snapshot()).activity).toMatchObject([{ target: a, parent: "interrupted",
    agents: [{ state: "waiting", via: expect.any(String), role: "reviewer" }] }])
  expect(child.call).toHaveBeenCalledWith("thread/unsubscribe", expect.objectContaining({ threadId: a.threadId }))
  turnId = "second"
  await submit()
  const after = await snapshot()
  expect(after.pending[0].token).toBe(before.pending[0].token)
  expect(after.activity![0].agents).toHaveLength(1)
  expect(after.activity![0].parent).toBe("working")
  expect(after.pending[0].turnId).toBe("one")
  expect(after.pending[0].source?.agentToken).toBe(after.activity![0].agents[0].agentToken)
  complete()
  expect((await snapshot()).activity![0].parent).toBe("completed")
})

it.each(["early completion", "terminal reply"])("retains a surviving child after %s without a parent start event", async order => {
  delegate(() => {
    spawnWorkers()
    ask()
    if (order === "early completion") complete()
    return { turn: { id: turnId, status: order === "terminal reply" ? "completed" : "inProgress" } }
  })
  await submit()
  expect(app.requests.pending()).toEqual([])
  expect(app.turns.active(a.threadId)).toBeUndefined()
  emit({ kind: "request", method: "item/fileChange/requestApproval", id: 33,
    params: { threadId: "leaf", turnId: "leaf-turn", itemId: "file", startedAtMs: 1 } })
  await vi.waitFor(() => expect(app.requests.pending()).toHaveLength(1))
  const result = await snapshot()
  expect(result.activity).toMatchObject([{ target: a, parent: "completed", agents: [{ state: "waiting" }] }])
  expect(result.pending).toMatchObject([{ ...a, requestId: 33, turnId }])
})

it("reserves project and naming eligibility while the last worker is still being verified", async () => {
  await submit()
  delegate()
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const read = vi.mocked(child.call).getMockImplementation()!
  vi.mocked(child.call).mockImplementation(async (method, params) => {
    if (method === "thread/read" && (params as Target).threadId === "leaf") {
      entered.resolve()
      await gate.promise
    }
    return read(method, params)
  })
  child.sample = vi.fn()
  complete()
  try {
    expect(app.agents.busy(a.projectId, a.threadId)).toBe(true)
    expect(app.agents.busy(a.projectId, b.threadId)).toBe(false)
    await entered.promise
    expect((await snapshot()).activity).toEqual([])
    expect((await app.inject({ method: "DELETE", url: "/api/projects/" + a.projectId, headers })).statusCode).toBe(409)
    await expect(app.titles.suggest(a, null, randomUUID(), () => true)).resolves.toEqual({ status: "busy" })
    expect(child.sample).not.toHaveBeenCalled()
  } finally { gate.resolve() }
  await vi.waitFor(() => expect(app.agents.activity()[0]?.agents).toHaveLength(1))
  notify("turn/completed", { threadId: "leaf", turn: { id: "leaf-turn", status: "completed" } })
  expect(app.agents.busy(a.projectId)).toBe(false)
})

it("tracks workers without requests off-page and replays buffered closure without child history", async () => {
  await submit()
  delegate()
  complete("failed")
  delta("worker-private", "leaf")
  vi.spyOn(app.history, "list").mockResolvedValue({ items: [], next: "next" })
  await vi.waitFor(() => expect(app.agents.activity()[0]?.agents).toHaveLength(1))
  const result = await app.live.snapshot()
  expect(result.activity).toMatchObject([{ target: a, parent: "failed", agents: [{ state: "working" }] }])
  expect(result.summaries).toEqual([])
  expect(JSON.stringify(result)).not.toMatch(/worker-private|leaf-turn|branch-turn/)
  expect((await app.inject({ method: "DELETE", url: "/api/projects/" + a.projectId, headers })).statusCode).toBe(409)
  const gate = Promise.withResolvers<void>()
  vi.spyOn(app.history, "list").mockImplementation(async () => { await gate.promise; return { items: [], next: null } })
  const buffered = app.live.snapshot()
  notify("turn/completed", { threadId: "leaf", turn: { id: "leaf-turn", status: "completed" } })
  gate.resolve()
  expect((await buffered).activity).toEqual([])
  expect(app.agents.busy(a.projectId)).toBe(false)
})

it("clears worker controls on runtime loss", async () => {
  await waitingLeaf()
  rpc = null
  emit({ kind: "exit" })
  const lost = await app.live.snapshot()
  expect(lost.pending).toEqual([])
  expect(lost.activity).toEqual([])
})

it.each(["branch", "a"])("suspends and freshly verifies descendants when %s closes", async threadId => {
  const before = await waitingLeaf()
  const gate = Promise.withResolvers<void>()
  const read = vi.mocked(child.call).getMockImplementation()!
  vi.mocked(child.call).mockImplementation(async (method, params) => {
    if (method === "thread/read" && (params as Target).threadId === "leaf") await gate.promise
    return read(method, params)
  })
  notify("thread/closed", { threadId })
  expect(app.requests.pending()).toEqual([])
  expect((await app.live.snapshot()).activity).toEqual([])
  expect(app.agents.busy(a.projectId)).toBe(true)
  gate.resolve()
  await vi.waitFor(() => expect(app.requests.pending()).toHaveLength(1))
  const after = await snapshot()
  expect(after.pending[0].token).not.toBe(before.pending[0].token)
  expect(after.pending[0].source?.agentToken).not.toBe(before.pending[0].source?.agentToken)
  expect(after.activity![0].agents[0].turnToken).not.toBe(before.activity![0].agents[0].turnToken)
  expect(after.pending[0].requestId).toBe(33)
  notify("thread/closed", { threadId: "leaf" })
  expect(app.requests.pending()).toEqual([])
  expect((await snapshot()).activity).toEqual([])
})

it.each(["resolved", "invalid", "closed"])("does not restore %s callbacks after ancestor closure", async reason => {
  await waitingLeaf()
  const gate = Promise.withResolvers<void>()
  const read = vi.mocked(child.call).getMockImplementation()!
  vi.mocked(child.call).mockImplementation(async (method, params) => {
    if (method === "thread/read" && (params as Target).threadId === "leaf") {
      await gate.promise
      if (reason === "invalid") return {}
    }
    return read(method, params)
  })
  notify("thread/closed", { threadId: "branch" })
  expect(app.requests.pending()).toEqual([])
  if (reason === "resolved") notify("serverRequest/resolved", { threadId: "leaf", requestId: 33 })
  if (reason === "closed") notify("thread/closed", { threadId: "leaf" })
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  const result = await snapshot()
  expect(result.pending).toEqual([])
  if (reason === "invalid") expect(result.notices).toMatchObject([{ reason: "unassigned" }])
  if (reason !== "resolved") expect(result.activity).toEqual([])
})

it("withdraws worker controls on loss of project access", async () => {
  await waitingLeaf()
  const projects = app.projects.list()
  vi.spyOn(app.projects, "list").mockReturnValue(projects.map(p => ({ ...p, available: false })))
  const result = await app.live.snapshot()
  expect(result.pending).toEqual([])
  expect(result.activity).toEqual([])
  expect(app.requests.pending()).toEqual([])
})

it("retires the callback without replying when the worker completes", async () => {
  await waitingLeaf()
  const forget = vi.fn()
  child.forget = forget
  const error = vi.spyOn(child, "replyError")
  notify("turn/completed", { threadId: "leaf", turn: { id: "leaf-turn", status: "completed" } })
  expect(forget).toHaveBeenCalledWith(33)
  expect(error).not.toHaveBeenCalled()
  expect(app.requests.pending()).toEqual([])
})

it("removes activity and controls when fresh metadata contradicts the verified chain", async () => {
  await waitingLeaf()
  vi.mocked(child.call).mockResolvedValueOnce({})
  expect(await app.agents.verify(child, "leaf", "leaf-turn")).toBeNull()
  expect(app.agents.activity()).toEqual([])
  expect(app.requests.pending()).toEqual([])
})

it("rechecks the latest ancestry after paired closures during verification", async () => {
  const before = await waitingLeaf()
  notify("thread/closed", { threadId: "branch" })
  notify("thread/closed", { threadId: a.threadId })
  await new Promise(resolve => setImmediate(resolve))
  expect(app.requests.pending()).toHaveLength(1)
  expect(app.requests.pending()[0].token).not.toBe(before.pending[0].token)
})

it.each([1, 2])("rechecks each of %i staggered callbacks independently across ancestor closure", async count => {
  await submit()
  delegate()
  const gate = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const read = vi.mocked(child.call).getMockImplementation()!
  let reads = 0
  vi.mocked(child.call).mockImplementation(async (method, params) => {
    if (method === "thread/read" && (params as Target).threadId === "leaf" && ++reads === 1) {
      entered.resolve()
      await gate.promise
    }
    return read(method, params)
  })
  for (let id = 1; id <= count; id++) {
    emit({ kind: "request", method: "item/fileChange/requestApproval", id,
      params: { threadId: "leaf", turnId: "leaf-turn", itemId: "file-" + id, startedAtMs: 1 } })
  }
  await entered.promise
  if (count === 2) await vi.waitFor(() => expect(app.requests.pending()).toHaveLength(1))
  notify("thread/closed", { threadId: "branch" })
  if (count === 2) notify("thread/closed", { threadId: a.threadId })
  await vi.waitFor(() => expect(app.agents.activity()[0]?.agents).toHaveLength(1))
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  expect(app.requests.pending().map(p => p.requestId).sort()).toEqual(count === 1 ? [1] : [1, 2])
})

it("broadcasts only committed preference edits and recovers a lost reply from a snapshot", async () => {
  const laptop = await connect()
  const phone = await connect(session())
  const initial = await snapshot()
  const post = (payload: object, h = headers) => app.inject({ url: "/api/preferences", method: "POST", headers: h, payload })
  const edit = { key: "reviewer", choice: "user", revision: 0 }
  expect((await post(edit, { ...headers, "x-csrf-token": "" })).statusCode).toBe(403)
  expect((await post(edit, { ...headers, origin: "https://other.test" })).statusCode).toBe(403)
  const expired = session()
  const digest = createHash("sha256").update(expired.cookie.split("=")[1]).digest("base64url")
  db.prepare("UPDATE sessions SET expires_at=0 WHERE token_digest=?").run(digest)
  expect((await post(edit, expired)).statusCode).toBe(401)
  for (const payload of [{ ...edit, revision: -1 }, { ...edit, choice: "unknown" }, { ...edit, extra: true }]) {
    expect((await post(payload)).statusCode).toBe(400)
  }
  expect((await post({ key: "naming", enabled: true, revision: 0 })).statusCode).toBe(409)
  const race = await Promise.all([post(edit), post(edit), post({ key: "naming", enabled: false, revision: 0 })])
  expect(race.map(r => r.statusCode).sort()).toEqual([200, 200, 409])
  const committed = { reviewer: { choice: "user", revision: 1 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 1 } }
  expect((await snapshot()).preferences).toEqual(committed)
  const { applyEnvelope } = await import("../../src/shared/events.js")
  for (const device of [laptop, phone]) {
    await vi.waitFor(() => expect(device.frames.filter(f => f.change.type === "preferences")).toHaveLength(2))
    expect(device.frames.reduce(applyEnvelope, initial).preferences).toEqual(committed)
  }
  const state = await snapshot()
  state.preferences!.predictions = { enabled: true, revision: 3, model: "luna" }
  const merged = applyEnvelope(state, { generation: state.generation, seq: state.seq + 1,
    change: { type: "preferences", value: { reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: true, revision: 2 } } } })
  expect(merged.preferences).toEqual({ reviewer: committed.reviewer, predictions: { enabled: true, revision: 3, model: "luna" }, naming: { enabled: true, revision: 2 } })
})

async function cues(device: Awaited<ReturnType<typeof connect>>) {
  const state = await snapshot()
  await vi.waitFor(() => expect(device.frames.at(-1)?.seq).toBe(state.seq))
  expect(state).not.toHaveProperty("cue")
  return device.frames.flatMap(({ change }) => change.type === "cue" ? [change.value] : [])
}

it.each([true, false])("preserves the first cue through ancestor suspension until resolution (during check=%s)", async during => {
  const device = await connect()
  const [original] = (await waitingLeaf()).pending
  notify("thread/closed", { threadId: "branch" })
  if (!during) await vi.waitFor(() => expect(app.requests.pending()[0]?.token).toEqual(expect.any(String)))
  notify("serverRequest/resolved", { threadId: "leaf", requestId: 33 })
  const events = await cues(device)
  expect(events).toHaveLength(1)
  expect(device.frames.map(f => f.change)).toContainEqual(expect.objectContaining({
    type: "suspended", key: expect.objectContaining({ token: original.token }),
  }))
  const resolved = device.frames.map(f => f.change).filter(c => c.type === "resolved")
  expect(resolved).toMatchObject([{ cueId: events[0].id }])
  expect(app.requests.pending()).toEqual([])
})

it("cues a new request, parent completion and verified worker once despite token refresh and duplicate frames", async () => {
  const device = await connect()
  const before = await waitingLeaf()
  notify("thread/closed", { threadId: "branch" })
  await vi.waitFor(() => expect(app.requests.pending()[0]?.token).toEqual(expect.any(String)))
  expect(app.requests.pending()[0].token).not.toBe(before.pending[0].token)
  complete()
  complete()
  for (let i = 0; i < 2; i++) {
    notify("turn/completed", { threadId: "leaf", turn: { id: "leaf-turn", status: "completed" } })
  }
  const events = await cues(device)
  expect(events.map(e => e.kind)).toEqual(["attention", "done", "worker"])
  expect(events.map(e => e.target)).toEqual([a, a, a])
  expect(new Set(events.map(e => e.id)).size).toBe(3)
  expect(new Set(events.map(e => e.alias)).size).toBe(1)
  expect(events[0].alias).toBe(before.selectedAlias)
  expect(events[0].alias).toBeTruthy()
  expect(JSON.stringify(events)).not.toMatch(/leaf|branch|Atlas/)
})

it("cues global warnings and terminal failure, ignoring retry, interruption and history recovery", async () => {
  const device = await connect()
  await submit()
  notify("error", { threadId: "a", turnId, error: { message: "retry" }, willRetry: true })
  complete("interrupted")
  turnId = "second"
  await submit()
  emit({ kind: "request", method: "execCommandApproval", id: 9, params: {} })
  notify("error", { threadId: "a", turnId, error: { message: "failed" }, willRetry: false })
  complete("failed")
  app.live.publish({ type: "turn", target: a, turn: { id: "recovered", items: [], state: "completed" }, updatedAt: 1 })
  expect(await cues(device)).toMatchObject([
    { kind: "attention", target: null, alias: null }, { kind: "attention", target: a },
  ])
})

it("carries the opaque cue ID through a fast resolution without broadcasting the answer token as cue ID", async () => {
  const device = await connect()
  await submit()
  ask()
  const pending = app.requests.pending()[0]
  notify("serverRequest/resolved", { threadId: a.threadId, requestId: 1 })
  const events = await cues(device)
  expect(events).toHaveLength(1)
  expect(events[0].id).not.toBe(pending.token)
  expect(device.frames.find(frame => frame.change.type === "resolved")?.change)
    .toMatchObject({ cueId: events[0].id })
})
