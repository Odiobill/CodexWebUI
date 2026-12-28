import { randomUUID } from "node:crypto"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import type { FastifyInstance } from "fastify"
import { afterEach, expect, it, vi } from "vitest"
import { createAgents } from "../../src/server/codex/agents.js"
import type { Rpc } from "../../src/server/codex/transport.js"

const root = { projectId: "p", threadId: "main" }
function fixture() {
  const registration = { path: "/work", inode: "1", device: "2" }
  const metadata = new Map<string, Record<string, unknown>>()
  metadata.set("main", { source: "cli", parentThreadId: null })
  function worker(id: string, parent = "main", depth = 1, alias = "subAgent") {
    const data = { parentThreadId: parent, source: {
      [alias]: { thread_spawn: { parent_thread_id: parent, depth } },
    } }
    metadata.set(id, data)
    return data
  }
  const call = vi.fn(async (method: string, params: unknown): Promise<unknown> => {
    const { threadId: id } = params as { threadId: string }
    if (method !== "thread/read") throw Error()
    return { thread: { id, sessionId: "s", cwd: "/work", ...metadata.get(id) } }
  })
  const rpc: Rpc = { generation: "g", call, reply() {}, replyError() {}, onFrame: () => () => {}, async close() {} }
  const runtime = { current: rpc }
  const publish = vi.fn()
  const agents = createAgents({ runtime, projects: { requireRegistration: async () => ({ ...registration }) },
    live: { publish } } as unknown as FastifyInstance)
  const notify = (method: string, params: unknown) => agents.observe(rpc, { kind: "notification", method, params })
  const start = (threadId: string, id = threadId + "-turn") =>
    notify("turn/started", { threadId, turn: { id, status: "inProgress" } })
  function spawn(id: string, threadId = "main", activity = false, senderThreadId = threadId) {
    notify("item/completed", { threadId, turnId: threadId + "-turn", item: activity
      ? { type: "subAgentActivity", kind: "started", agentThreadId: id, agentPath: "same" }
      : { type: "collabAgentToolCall", senderThreadId, receiverThreadIds: [id], tool: "spawnAgent", status: "completed" } })
  }
  return { agents, rpc, runtime, call, registration, worker, spawn, start, notify, publish }
}

afterEach(() => { vi.useRealTimers() })

it("verifies nested and reordered spawns only under a web root", async () => {
  vi.useFakeTimers()
  const { agents, rpc, worker, spawn, start, call } = fixture()
  worker("a")
  worker("b", "a", 2, "subagent")
  start("b")
  spawn("b", "a", true)
  const pending = agents.verify(rpc, "b", "b-turn")
  start("a")
  spawn("a")
  agents.root(rpc, root, "main-turn")
  const origin = await pending
  expect(origin?.target).toEqual(root)
  expect(origin?.depth).toBe(2)
  expect(origin).toMatchObject({ parentId: "a", threadId: "b", turnId: "b-turn", rootTurnId: "main-turn" })
  expect(call.mock.calls).toEqual(expect.arrayContaining(
    ["a", "b", "main"].map(threadId => ["thread/read", { threadId, includeTurns: false }])))
  expect(call).toHaveBeenCalledTimes(3)
  worker("external")
  start("external")
  const other = agents.verify(rpc, "external", "external-turn")
  await vi.advanceTimersByTimeAsync(3000)
  const unlinked = await other
  expect(unlinked).toBeNull()
})

it.each(["spoof", "alias", "cwd", "session", "depth", "parent", "source", "cycle", "cli", "registration", "conflict"])(
  "rejects %s evidence", async reason => {
    vi.useFakeTimers()
    const { rpc, agents, registration, worker, spawn, start } = fixture()
    if (reason !== "cli") agents.root(rpc, root, "main-turn")
    const row = worker("child")
    if (reason === "alias") row.source.subagent = { thread_spawn: { parent_thread_id: "other", depth: 1 } }
    if (reason === "cwd") Object.assign(row, { cwd: "/different" })
    if (reason === "session") Object.assign(row, { sessionId: "other" })
    if (reason === "depth") row.source.subAgent.thread_spawn.depth = 2
    if (reason === "parent") row.parentThreadId = "other"
    if (reason === "source") row.source.subAgent.thread_spawn.parent_thread_id = "other"
    if (reason === "registration") registration.inode = "3"
    start("child")
    if (reason === "cycle") {
      start("a")
      spawn("a", "child")
      spawn("child", "a")
    } else spawn("child", "main", false, reason === "spoof" ? "other" : "main")
    if (reason === "conflict") spawn("child", "other")
    const result = agents.verify(rpc, "child", "child-turn")
    await vi.advanceTimersByTimeAsync(3000)
    expect(await result).toBeNull()
  })

it("retains sibling identity and the original root on later worker turns", async () => {
  const { agents, rpc, worker, start, spawn, notify } = fixture()
  agents.root(rpc, root, "main-turn")
  for (const id of ["one", "two"]) {
    Object.assign(worker(id), { agentNickname: "Atlas" })
    start(id)
    spawn(id)
  }
  const one = await agents.verify(rpc, "one", null)
  const two = await agents.verify(rpc, "two", null)
  expect(one?.agentToken).toBeTruthy()
  expect(two?.agentToken).toBeTruthy()
  expect(one?.agentToken).not.toEqual(two?.agentToken)
  notify("turn/completed", { threadId: "one", turn: { id: "one-turn" } })
  agents.root(rpc, root, "later")
  start("one", "second")
  expect(await agents.verify(rpc, "one", "second")).toMatchObject({ agentToken: one?.agentToken, rootTurnId: "main-turn" })
  expect(await agents.verify(rpc, "one", "one-turn")).toBeNull()
})

it("holds eight read slots after timeout and discards stale work on exit", async () => {
  vi.useFakeTimers()
  const { agents, rpc, runtime, call, worker, start, spawn, publish } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("a")
  start("a")
  spawn("a")
  const read = call.getMockImplementation()!
  const gate = Promise.withResolvers<void>()
  call.mockImplementation(async (...args) => { await gate.promise; return read(...args) })
  const results = Array.from({ length: 10 }, () => agents.verify(rpc, "a", "a-turn"))
  await vi.advanceTimersByTimeAsync(3000)
  expect(await Promise.all(results)).toEqual(Array(10).fill(null))
  expect(call).toHaveBeenCalledTimes(8)
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ type: "unsupported" }))
  expect(await agents.verify(rpc, "a", null)).toBeNull()
  expect(call).toHaveBeenCalledTimes(8)
  const pending = agents.verify(rpc, "unknown", "unknown-turn")
  agents.observe(rpc, { kind: "exit" })
  runtime.current = { ...rpc, generation: "next" }
  expect(await pending).toBeNull()
  expect(await agents.verify(rpc, "a", null)).toBeNull()
  gate.resolve()
  call.mockImplementation(read)
  agents.root(runtime.current, root, "main-turn")
  for (const [method, params] of [
    ["turn/started", { threadId: "a", turn: { id: "a-turn", status: "inProgress" } }],
    ["item/completed", { threadId: "main", turnId: "main-turn",
      item: { type: "subAgentActivity", kind: "started", agentThreadId: "a" } }],
  ] as const) agents.observe(runtime.current, { kind: "notification", method, params })
  expect(await agents.verify(runtime.current, "a", null)).toMatchObject({ target: root })
})

it("refuses a 129th worker while retaining active ancestry", async () => {
  vi.useFakeTimers()
  const { rpc, agents, worker, spawn, start, publish } = fixture()
  agents.root(rpc, root, "main-turn")
  for (let i = 0; i <= 128; i++) {
    worker(String(i))
    spawn(String(i))
    start(String(i))
  }
  const overflow = agents.verify(rpc, "128", null)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await overflow).toBeNull()
  expect(publish).toHaveBeenCalled()
  expect(await agents.verify(rpc, "0", null)).toMatchObject({ target: root })
})

it("rejects ambiguous simultaneous worker turns, including nullable associations", async () => {
  vi.useFakeTimers()
  const { rpc, agents, worker, spawn, start } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("a")
  spawn("a")
  start("a")
  start("a", "other")
  const result = agents.verify(rpc, "a", null)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await result).toBeNull()
})

it("joins stdio worker evidence to a confirmed web submission", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codex-workers-"))
  const path = join(dir, "fake.mjs")
  copyFileSync(new URL("../fixtures/fake-codex.mjs", import.meta.url), path)
  writeFileSync(path + ".e2e", dir)
  const config = readConfig({ ORIGIN: "https://example.test", STATE_DIR: join(dir, "state"), CODEX_PATH: path })
  const db = openStore(config.stateDir)
  const app = buildApp(config, db)
  try {
    await app.runtime.retry()
    const rpc = app.runtime.current!
    const projects = app.projects.forSession("owner")
    const project = await projects.register("Work", await projects.preview(dir, false))
    const result = await app.turns.submit({ opId: randomUUID(), projectId: project.id, text: "Delegate" })
    expect(result.state).toBe("accepted")
    await rpc.call("fixture/spawn", { threadId: result.threadId, childId: "a" })
    await rpc.call("fixture/spawn", { threadId: "a", childId: "b", activity: true })
    expect(await app.agents.verify(rpc, "b", "b-turn")).toMatchObject({
      target: { projectId: project.id, threadId: result.threadId }, rootTurnId: result.turnId, depth: 2,
    })
  } finally {
    await app.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it("reclaims a completed leaf under pressure and excludes the web root from worker capacity", async () => {
  vi.useFakeTimers()
  const { rpc, agents, worker, spawn, start, notify } = fixture()
  start("main")
  agents.root(rpc, root, "main-turn")
  for (let i = 0; i < 128; i++) {
    worker(String(i))
    spawn(String(i))
    start(String(i))
  }
  const last = agents.verify(rpc, "127", null)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await last).toMatchObject({ target: root })
  notify("turn/completed", { threadId: "0", turn: { id: "0-turn" } })
  worker("next")
  spawn("next")
  start("next")
  const replacement = agents.verify(rpc, "next", null)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await replacement).toMatchObject({ target: root })
})

it("rejects a completed worker turn even if its start is replayed", async () => {
  vi.useFakeTimers()
  const { rpc, agents, worker, spawn, start, notify } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("a")
  spawn("a")
  start("a")
  notify("turn/completed", { threadId: "a", turn: { id: "a-turn" } })
  start("a")
  const result = agents.verify(rpc, "a", "a-turn")
  await vi.advanceTimersByTimeAsync(3000)
  expect(await result).toBeNull()
})

it("allows depth eight and refuses deeper workers before reading metadata", async () => {
  vi.useFakeTimers()
  const { rpc, agents, worker, spawn, start, call } = fixture()
  agents.root(rpc, root, "main-turn")
  for (let i = 1; i <= 9; i++) {
    const parent = i === 1 ? "main" : String(i - 1)
    worker(String(i), parent, i)
    start(String(i))
    spawn(String(i), parent)
  }
  expect(await agents.verify(rpc, "8", null)).toMatchObject({ depth: 8 })
  await vi.advanceTimersByTimeAsync(0)
  call.mockClear()
  const result = agents.verify(rpc, "9", null)
  await vi.advanceTimersByTimeAsync(3000)
  expect(await result).toBeNull()
  expect(call).not.toHaveBeenCalled()
})

it("never reassigns an early nullable request after its worker turn finishes", async () => {
  vi.useFakeTimers()
  const { rpc, agents, worker, spawn, start, notify } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("a")
  start("a")
  const result = agents.verify(rpc, "a", null)
  notify("turn/completed", { threadId: "a", turn: { id: "a-turn" } })
  start("a", "next")
  spawn("a")
  await vi.advanceTimersByTimeAsync(3000)
  expect(await result).toBeNull()
})

it.each(["spawn", "start"])("pins %s evidence while a worker awaits its other event at capacity", async first => {
  vi.useFakeTimers()
  const { agents, rpc, worker, spawn, start } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("pending")
  if (first === "spawn") spawn("pending")
  else {
    start("pending")
    await vi.advanceTimersByTimeAsync(2900)
  }
  const pending = agents.verify(rpc, "pending", "pending-turn")
  await vi.advanceTimersByTimeAsync(200)
  for (let i = 0; i < 128; i++) {
    spawn(String(i))
    start(String(i))
  }
  if (first === "spawn") start("pending")
  else spawn("pending")
  await vi.advanceTimersByTimeAsync(2800)
  expect(await pending).toMatchObject({ target: root, threadId: "pending" })
})

it("recovers a reused worker after overlapping turns complete", async () => {
  const { agents, rpc, worker, spawn, start, notify } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("a")
  spawn("a")
  start("a", "one")
  start("a", "two")
  expect(await agents.verify(rpc, "a", null)).toBeNull()
  for (const id of ["two", "one"]) notify("turn/completed", { threadId: "a", turn: { id } })
  expect(await agents.verify(rpc, "a", null)).toBeNull()
  start("a", "fresh")
  expect(await agents.verify(rpc, "a", null)).toMatchObject({ turnId: "fresh", target: root })
})

it.each([true, false])("preserves overlap quarantine under eviction pressure (linked=%s)", async linked => {
  vi.useFakeTimers()
  const { agents, rpc, worker, spawn, start, publish } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("a")
  if (linked) spawn("a")
  for (let i = 0; i < 9; i++) start("a", "turn-" + i)
  expect(publish).toHaveBeenCalledWith(expect.objectContaining({ type: "unsupported" }))
  await vi.advanceTimersByTimeAsync(3100)
  for (let i = 0; i < 128; i++) spawn("other-" + i)
  spawn("a")
  start("a", "turn-0")
  expect(await agents.verify(rpc, "a", null)).toBeNull()
})

it("uses distinct stable labels and omits untrusted role text", async () => {
  const { agents, rpc, worker, spawn, start, notify } = fixture()
  agents.root(rpc, root, "main-turn")
  for (const id of ["first", "second"]) {
    Object.assign(worker(id), { agentNickname: "Atlas", agentRole: "review\u202e<script>" })
    spawn(id)
    start(id)
  }
  await vi.waitFor(() => expect(agents.activity()[0]?.agents).toHaveLength(2))
  const [first, second] = agents.activity()[0].agents
  expect(first.label).not.toEqual(second.label)
  expect(first.role).toBeUndefined()
  notify("turn/completed", { threadId: "first", turn: { id: "first-turn" } })
  expect(agents.activity()[0].agents).toEqual([second])
})

it("does not reuse a role from a prior worker turn", async () => {
  const { agents, rpc, worker, spawn, start, notify } = fixture()
  agents.root(rpc, root, "main-turn")
  Object.assign(worker("one"), { agentRole: "reviewer" })
  spawn("one")
  start("one")
  await agents.verify(rpc, "one", "one-turn")
  expect(agents.activity()[0].agents[0].role).toBe("reviewer")
  notify("turn/completed", { threadId: "one", turn: { id: "one-turn" } })
  worker("one")
  start("one", "next")
  await agents.verify(rpc, "one", "next")
  expect(agents.activity()[0].agents[0].role).toBeUndefined()
})

it("rechecks an initial verification after ancestor closure within its original deadline", async () => {
  vi.useFakeTimers()
  const { agents, rpc, worker, spawn, start, notify, call } = fixture()
  agents.root(rpc, root, "main-turn")
  worker("one")
  spawn("one")
  start("one")
  const gate = Promise.withResolvers<void>()
  const read = call.getMockImplementation()!
  call.mockImplementationOnce(async (...args) => { await gate.promise; return read(...args) })
  const pending = agents.verify(rpc, "one", "one-turn")
  await vi.advanceTimersByTimeAsync(2000)
  notify("thread/closed", { threadId: "main" })
  await vi.advanceTimersByTimeAsync(500)
  gate.resolve()
  expect(await pending).toMatchObject({ threadId: "one", turnId: "one-turn" })
})
