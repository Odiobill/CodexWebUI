import { afterEach, expect, it, vi } from "vitest"
import { createHistory, HistoryError } from "../../src/server/codex/history.js"
import type { Rpc } from "../../src/server/codex/transport.js"

const target = { projectId: "project", threadId: "thread" }
const project = { id: "project", path: process.cwd(), source: "fixture", device: "1", inode: "2" }
const thread = { id: "thread", cwd: project.path, source: "cli", updatedAt: 0, preview: "",
  ephemeral: false, status: { type: "idle" } }
const message = { type: "agentMessage", id: "item", text: "final answer" }
const turn = { id: "turn", status: "completed", items: [], itemsView: "notLoaded" }
const missing = { statusCode: 404, retryable: false, message: "Unknown thread" }
const limit = { statusCode: 503, retryable: true, message: "Artifact history limit reached. Retry shortly." }
const incomplete = { statusCode: 503, retryable: true, message: "Artifact history could not be verified. Retry shortly." }
const restarted = { statusCode: 503, retryable: true, message: "Codex restarted. Retry shortly." }
async function rejectsWith(request: Promise<string>, expected: typeof missing) {
  await expect(request).rejects.toBeInstanceOf(HistoryError)
  await expect(request).rejects.toMatchObject(expected)
}
type Script = (method: string, params: { cursor?: string | null }) => unknown
function fixture(script: Script) {
  const call = vi.fn(async (method: string, params: Parameters<Script>[1]) => {
    const response = script(method, params)
    if (response !== undefined) return response
    if (method === "thread/read") return { thread }
    if (method === "thread/list") return { data: [thread] }
    if (method === "thread/turns/list") return { data: [turn] }
    if (method === "thread/items/list") return { data: [{ turnId: turn.id, item: message }] }
    throw Error("Unexpected RPC")
  })
  const rpc = { call } as unknown as Rpc
  let current: Rpc | null = rpc
  const history = createHistory(() => current, async () => project)
  return { call, lookup: () => history.artifactMessage(target, turn.id, message.id, rpc, project),
    disconnect: () => { current = null } }
}
afterEach(() => vi.useRealTimers())

it("finds an old turn and late item with lightweight pages and read-only calls", async () => {
  const { lookup, call } = fixture((method, { cursor }) => {
    if (method === "thread/turns/list" && !cursor)
      return { data: Array.from({ length: 20 }, (_, i) => ({ ...turn, id: String(i) })), nextCursor: "older" }
    if (method === "thread/items/list" && Number(cursor) < 21)
      return { data: [{ turnId: turn.id, item: { ...message, id: "other" } }], nextCursor: String(Number(cursor) + 1) }
  })
  await expect(lookup()).resolves.toBe("final answer")
  for (const [method, params] of call.mock.calls) {
    expect(["thread/read", "thread/list", "thread/turns/list", "thread/items/list"]).toContain(method)
    if (method === "thread/turns/list") expect(params).toMatchObject({ limit: 20, itemsView: "notLoaded" })
    if (method === "thread/items/list") expect(params).toMatchObject({ limit: 1, turnId: "turn" })
  }
})

it("counts the membership page and never starts page 101", async () => {
  const { call, lookup } = fixture((method, { cursor }) =>
    method === "thread/items/list" ? { data: [], nextCursor: String(Number(cursor) + 1) } : undefined)
  await rejectsWith(lookup(), limit)
  expect(call.mock.calls.filter(([method]) => method.endsWith("/list"))).toHaveLength(100)
})

it("retains two expired slots until their RPCs settle and starts no further pages", async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<unknown>()
  let stall = true
  const { call, lookup } = fixture(method => method === "thread/read" && stall ? pending.promise : undefined)
  const running = [lookup(), lookup()].map(request => rejectsWith(request, limit))
  await vi.advanceTimersByTimeAsync(10_000)
  await Promise.all(running)
  await rejectsWith(lookup(), limit)
  expect(call).toHaveBeenCalledTimes(2)
  stall = false
  pending.resolve({ thread })
  await vi.advanceTimersByTimeAsync(0)
  expect(call).toHaveBeenCalledTimes(2)
  await expect(lookup()).resolves.toBe("final answer")
})

it.each([
  ["loop", (m: string) => m === "thread/items/list" ? { data: [], nextCursor: "again" } : undefined],
  ["wrong turn", (m: string) => m === "thread/items/list" ? { data: [{ turnId: "other", item: message }] } : undefined],
  ["user message", (m: string) => m === "thread/items/list" ? { data: [{ turnId: "turn", item: { ...message, type: "userMessage" } }] } : undefined],
  ["active turn", (m: string) => m === "thread/turns/list" ? { data: [{ ...turn, status: "inProgress" }] } : undefined],
  ["archived", (m: string) => m === "thread/list" ? { data: [] } : undefined],
  ["missing turn", (m: string) => m === "thread/turns/list" ? { data: [] } : undefined],
  ["missing item", (m: string) => m === "thread/items/list" ? { data: [] } : undefined],
] as const)("rejects %s", async (_, script) => {
  await rejectsWith(fixture(script).lookup(), missing)
})

it("accepts a complete included item and refuses a changed RPC", async () => {
  const full = fixture(m => m === "thread/turns/list" ? { data: [{ ...turn, itemsView: "full", items: [message] }] } : undefined)
  await expect(full.lookup()).resolves.toBe(message.text)
  expect(full.call.mock.calls.some(([m]) => m === "thread/items/list")).toBe(false)
  const changed = fixture(m => { if (m === "thread/turns/list") changed.disconnect() })
  await rejectsWith(changed.lookup(), restarted)
})

it("accepts a match on page 100", async () => {
  const { lookup, call } = fixture((method, { cursor }) => {
    if (method === "thread/items/list" && Number(cursor) < 97)
      return { data: [], nextCursor: String(Number(cursor) + 1) }
  })
  await expect(lookup()).resolves.toBe(message.text)
  expect(call.mock.calls.filter(([method]) => method.endsWith("/list"))).toHaveLength(100)
})

it("marks unavailable pagination retryable when included evidence is incomplete", async () => {
  const { lookup } = fixture(m => {
    if (m === "thread/turns/list") return { data: [{ ...turn, itemsView: "summary", items: [message] }] }
    if (m === "thread/items/list") throw Object.assign(Error(), { code: -32601 })
  })
  await rejectsWith(lookup(), incomplete)
})
