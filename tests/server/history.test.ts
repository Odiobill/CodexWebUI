import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { connect, type Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

const origin = "https://example.test"
let root: string
let work: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let headers: Record<string, string>
let projectId: string
let threads: ReturnType<typeof thread>[]
let calls: string[]
let resumedIds: string[]
let released: string[]
let writerBusy: boolean

function thread(id: string, cwd: string, source: unknown, preview = "First message") {
  return {
    id, cwd, source, preview, name: null as string | null, archived: false,
    sessionId: id, projectId: null, turns: [], cliVersion: "0.180.0", modelProvider: "openai",
    createdAt: 1700000000, updatedAt: 1700000001, ephemeral: false,
    status: { type: "idle", activeFlags: [] as string[] },
    history: preview ? [message("first", preview)] : [],
  }
}

function message(id: string, text: string) {
  const items: { id: string; type: string; [field: string]: unknown }[] = [
    { id: id + "-input", type: "userMessage", content: [{ type: "text", text }] },
    { id: id + "-reply", type: "agentMessage", text: "Response" },
  ]
  return { id, status: "completed", items }
}

function page<T>(data: T[], cursor?: string) {
  const offset = Number(cursor ?? 0)
  return { data: data.slice(offset, offset + 1), nextCursor: offset + 1 < data.length ? String(offset + 1) : null }
}

const rpc: Rpc = {
  generation: "test",
  async call(method, params) {
    calls.push(method)
    const p = params as Record<string, string>
    if (method === "thread/list") {
      expect(p).toMatchObject({ archived: false, sortKey: "updated_at", sortDirection: "desc",
        sourceKinds: ["cli", "vscode", "appServer"] })
      expect(p.cwd).toBeUndefined()
      const matching = threads.filter(t => !t.archived && (!p.includedThreadIds || p.includedThreadIds.includes(t.id))
        && (t.name ?? t.preview).toLowerCase().includes((p.searchTerm ?? "").toLowerCase()))
      return page(matching, p.cursor)
    }
    const current = threads.find(t => t.id === p.threadId)
    if (!current) throw Object.assign(new Error(), { category: "unknown_thread" })
    if (method === "thread/read") {
      expect(p.includeTurns).toBe(false)
      return { thread: current }
    }
    if (method === "thread/turns/list") {
      expect(p.itemsView).toBe("full")
      const turns = [...current.history].reverse().map(turn => ({ ...turn, items: [], itemsView: "summary" }))
      return page(turns, p.cursor)
    }
    if (method === "thread/items/list") {
      expect(p.limit).toBe(1)
      const entries = current.history.flatMap(turn => turn.items.map(item => ({ turnId: turn.id, item })))
      return page(entries.filter(entry => !p.turnId || entry.turnId === p.turnId), p.cursor)
    }
    if (method === "thread/resume") {
      if (writerBusy) throw Object.assign(new Error(), { category: "active_writer" })
      resumedIds.push(p.threadId)
      return { thread: current, cwd: current.cwd }
    }
    if (method === "thread/unsubscribe") {
      released.push(p.threadId)
      return { status: "unsubscribed" }
    }
    throw new Error("Unexpected RPC " + method)
  },
  reply() {},
  replyError() {},
  onFrame() { return () => {} },
  async close() {},
}

async function register(path = work) {
  const session = app.projects.forSession("owner")
  const project = await session.register("Work", await session.preview(path, false))
  return project.id
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-history-"))
  work = join(root, "work")
  mkdirSync(join(work, "nested"), { recursive: true })
  const alias = join(root, "alias")
  symlinkSync(work, alias)
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(rpc)
  const token = randomBytes(32).toString("base64url")
  const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("owner", digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  projectId = await register()
  threads = [
    thread("nested", join(work, "nested"), "cli"), thread("empty", work, "cli", ""),
    thread("batch", work, "exec"), thread("agent", work, { subAgent: "review" }),
    thread("foreign", root, "cli"), thread("archived", work, "cli"),
    thread("cli-alias", alias, "cli"), thread("pwa", work, "vscode"),
  ]
  threads[5].archived = true
  threads[6].name = "CLI title"
  calls = []
  resumedIds = []
  released = []
  writerBusy = false
})

afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

function search(q = "", cursor?: string) {
  return app.inject({ method: "POST", url: "/api/projects/" + projectId + "/threads/search", headers,
    payload: { q, cursor } })
}

function read(id: string, cursor?: string) {
  return app.inject({ url: "/api/projects/" + projectId + "/threads/" + id, headers, query: cursor ? { cursor } : {} })
}

async function reconnect(path: string) {
  const preview = await app.projects.forSession("owner").preview(path, false)
  const result = await app.inject({
    method: "POST", url: "/api/projects/" + projectId + "/reconnect", headers, payload: { preview },
  })
  expect(result.statusCode).toBe(200)
}

it.each(["thread/list", "thread/turns/list"])("rejects a stale %s after reconnecting an alias", async method => {
  const alias = join(root, "registered")
  symlinkSync(work, alias)
  await app.inject({ method: "DELETE", url: "/api/projects/" + projectId, headers })
  projectId = await register(alias)
  threads[7].status.type = "active"
  const paused = Promise.withResolvers<void>()
  const proceed = Promise.withResolvers<void>()
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (name, params) => {
    const result = await call(name, params)
    if (name === method) {
      paused.resolve()
      await proceed.promise
    }
    return result
  })
  const response = method === "thread/list" ? search() : read("pwa")
  await paused.promise
  try {
    unlinkSync(alias)
    symlinkSync(join(work, "nested"), alias)
    await reconnect(alias)
  } finally {
    proceed.resolve()
  }
  expect((await response).statusCode).toBe(409)
})

it("invalidates both cursors when reconnecting a replacement at the same path", async () => {
  threads.push(...Array.from({ length: 19 }, (_, i) => thread("older-" + i, work, "appServer")))
  threads[7].history.push(...Array.from({ length: 20 }, (_, i) => message("new-" + i, "Latest")))
  const listCursor = (await search()).json().next
  const turnCursor = (await read("pwa")).json().next
  expect(listCursor).toEqual(expect.any(String))
  expect(turnCursor).toEqual(expect.any(String))
  renameSync(work, work + ".old")
  mkdirSync(work)
  await reconnect(work)
  expect((await search("", listCursor)).statusCode).toBe(400)
  expect((await read("pwa", turnCursor)).statusCode).toBe(400)
})

it("resumes the CLI ID after an external follow-up", async () => {
  const result = await search()
  expect(result.statusCode).toBe(200)
  const visibleIds = result.json().items.map((item: { threadId: string }) => item.threadId)
  expect(visibleIds).toEqual(["cli-alias","pwa"])
  expect(result.json().items[0]).toMatchObject({ projectId, title: "CLI title", updatedAt: 1700000001000 })
  const first = (await read("cli-alias")).json()
  expect(first.items[0].items[0].id).toBe("first-input")
  expect(released).toContain("cli-alias")
  threads[6].history.push(...Array.from({ length: 19 }, (_, i) => message("cli-" + i, "More history")))
  threads[6].history.push(message("follow-up", "from CLI"))
  const latest = (await read("cli-alias")).json()
  expect(latest.items).toHaveLength(20)
  const latestItem = latest.items[0].items[0]
  expect(latestItem.text).toBe("from CLI")
  expect(latest.items[0].items[1]).toMatchObject({ id: "follow-up-reply", text: "Response" })
  const older = (await read("cli-alias", latest.next)).json()
  expect(older.items).toEqual(first.items)
  const callsBeforeSend = calls.slice()
  expect(callsBeforeSend).not.toContain("thread/start")
  await app.history.resume({ projectId, threadId: "cli-alias" })
  expect(resumedIds).toEqual(["cli-alias"])
})

it("pages by visible results and searches titles across aliases", async () => {
  threads.push(...Array.from({ length: 19 }, (_, i) => thread("older-" + i, work, "appServer")))
  const first = (await search()).json()
  expect(first.items).toHaveLength(20)
  expect(first.next).toEqual(expect.any(String))
  const second = (await search("", first.next)).json()
  expect(second.items.map((item: { threadId: string }) => item.threadId)).toEqual(["older-18"])
  expect(second.next).toBeNull()
  expect((await search("title")).json().items).toEqual([first.items[0]])
})

it("verifies empty previews with real user input across item pages", async () => {
  const entry = thread("blank", work, "appServer", "")
  entry.history.push(message("blank", "  "), message("real", "Actual message"))
  threads.unshift(entry)
  expect((await search()).json().items[0]).toMatchObject({ threadId: "blank", title: "Actual message" })
})

it("checks full turns when older Codex histories lack item pagination", async () => {
  const call = rpc.call
  const stub = vi.spyOn(rpc, "call").mockImplementation(async (method, params) => {
    if (method === "thread/items/list") throw Object.assign(new Error(), { code: -32601 })
    if (method === "thread/turns/list") return { data: [message("real", "Actual message")] }
    return call(method, params)
  })
  expect((await search()).json().items[0]).toMatchObject({ threadId: "empty", title: "Actual message" })
  stub.mockRestore()
})

it("keeps the subscription when a thread becomes active during a snapshot", async () => {
  const call = rpc.call
  const stub = vi.spyOn(rpc, "call").mockImplementation(async (method, params) => {
    const result = await call(method, params)
    if (method === "thread/turns/list") threads[7].status = { type: "active", activeFlags: ["waitingOnUserInput"] }
    return result
  })
  expect((await read("pwa")).statusCode).toBe(200)
  expect(released).toEqual([])
  stub.mockRestore()
})

it("keeps command output and renders local or remote images as placeholders", async () => {
  const turn = threads[7].history[0]
  Object.assign(turn.items[0], { content: [
    { type: "text", text: "Check" }, { type: "localImage", path: "/private/file" },
    { type: "image", url: "https://example.test/secret" },
    { type: "image", url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==" },
  ] })
  turn.items.push({ id: "cmd", type: "commandExecution",
    command: "ls", aggregatedOutput: "file", status: "completed", exitCode: 0,
  })
  const result = await read("pwa")
  expect(result.json().items[0].items).toMatchObject([
    { id: "first-input", text: "Check", images: [null, null, "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg=="] },
    { id: "first-reply", text: "Response" },
    { id: "cmd", text: "ls", output: "file", status: "completed", exitCode: 0 },
  ])
  expect(result.body).not.toContain("/private/file")
  expect(result.body).not.toContain("https://example.test")
})

it("blocks direct reads and resumes of foreign, archived, batch, agent and unknown IDs", async () => {
  for (const threadId of ["nested", "foreign", "archived", "batch", "agent", "unknown"]) {
    expect((await read(threadId)).statusCode).toBe(404)
    await expect(app.history.resume({ projectId, threadId })).rejects.toMatchObject({ statusCode: 404 })
  }
  expect(resumedIds).toEqual([])
  expect(calls).not.toContain("thread/turns/list")
})

it("allows only internal recovery of a known empty thread before indexing", async () => {
  const target = { projectId, threadId: "empty" }
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (method, params) =>
    method === "thread/list" ? { data: [] } : call(method, params))
  expect((await read("empty")).statusCode).toBe(404)
  expect(await app.history.checkStarted(target)).toMatchObject({ id: "empty", cwd: work })
  await expect(app.history.checkStarted({ ...target, threadId: "foreign" })).rejects.toMatchObject({ statusCode: 404 })
})

it("restores CLI history when the registration is replaced", async () => {
  const removed = await app.inject({ method: "DELETE", url: "/api/projects/" + projectId, headers })
  expect(removed.statusCode).toBe(204)
  expect((await read("cli-alias")).statusCode).toBe(404)
  projectId = await register()
  expect((await read("cli-alias")).statusCode).toBe(200)
  expect((await search()).json().items[0]).toMatchObject({ projectId, threadId: "cli-alias" })
})

it("keeps running and waiting threads subscribed and protects a resumed thread during a read", async () => {
  const target = { projectId, threadId: "pwa" }
  await app.history.resume(target)
  await read("pwa")
  expect(released).not.toContain("pwa")
  threads[7].status = { type: "active", activeFlags: [] }
  await app.history.release(target)
  await read("pwa")
  threads[7].status.activeFlags.push("waitingOnApproval")
  await read("pwa")
  expect(released).not.toContain("pwa")
  threads[7].status = { type: "idle", activeFlags: [] }
  await app.history.release(target)
  expect(released).toEqual(["pwa"])
})

it("offers an actionable retry when another writer holds the thread", async () => {
  writerBusy = true
  await expect(app.history.resume({ projectId, threadId: "pwa" })).rejects.toMatchObject({
    statusCode: 409, retryable: true, message: expect.stringMatching(/retry/i),
  })
})

it("rejects malformed, unauthorized and offline requests", async () => {
  const url = "/api/projects/" + projectId + "/threads/pwa"
  expect((await app.inject(url)).statusCode).toBe(401)
  expect((await read("pwa", "")).statusCode).toBe(200)
  expect((await app.inject({ url: url + "?extra=1", headers })).statusCode).toBe(400)
  expect((await search("", "bad cursor")).statusCode).toBe(400)
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(null)
  expect((await search()).statusCode).toBe(503)
})

it("classifies native writer and missing-thread errors without exposing private details", async () => {
  const codexPath = join(root, "fake.mjs")
  writeFileSync(codexPath, `#!/usr/bin/env node
import { createInterface } from "node:readline"
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line)
  if (method === "initialized") continue
  const result = method === "initialize" ?
    { codexHome: "/tmp", platformFamily: "unix", platformOs: "linux", userAgent: "test" } :
    { requiresOpenaiAuth: false }
  const message = method === "thread/resume" ? "thread private-id already has an active writer"
    : method === "thread/read" ? "thread not loaded: private-id" : "invalid thread id: private-id"
  const error = { code: -32600, message }
  console.log(JSON.stringify(method.startsWith("thread/") ? { id, error } : { id, result }))
}`, { mode: 0o700 })
  const child = await connect(readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state"), CODEX_PATH: codexPath }))
  try {
    for (const [method, category] of [
      ["thread/resume", "active_writer"], ["thread/read", "unknown_thread"], ["thread/list", "unknown_thread"],
    ]) {
      const error = await child.call(method, { threadId: "private-id" }).catch(error => error)
      expect(error).toMatchObject({ category, code: -32600 })
      expect(String(error) + JSON.stringify(error)).not.toContain("private-id")
    }
  } finally {
    await child.close()
  }
})

it("retains a user message clientId distinct from its native item ID", async () => {
  threads[7].history[0].items[0].clientId = "client-operation"
  const first = (await read("pwa")).json().items[0].items[0]
  expect(first).toMatchObject({ id: "first-input", clientId: "client-operation" })
})

it("recovers a release deferred while native status was still active", async () => {
  const target = { projectId, threadId: "pwa" }
  await app.history.resume(target)
  threads[7].status.type = "active"
  await app.history.release(target)
  await expect(app.history.resume(target)).rejects.toMatchObject({ statusCode: 409 })
  threads[7].status.type = "idle"
  await app.history.resume(target)
  expect(released).toEqual(["pwa"])
  expect(resumedIds).toEqual(["pwa", "pwa"])
})

function rename(threadId: string, name: string, expectedName: string | null = null) {
  return app.inject({ method: "POST", url: "/api/threads/rename", headers,
    payload: { projectId, threadId, name, expectedName } }).then(response => response)
}

it("serializes off-page saves and compares native names inside the queue", async () => {
  const target = thread("t", work, "cli")
  threads.push(...Array.from({ length: 20 }, (_, i) => thread("row" + i, work, "cli")), target)
  expect((await search()).json().items).toHaveLength(20)
  const writes: unknown[] = []
  const release = Promise.withResolvers<void>()
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (method, params) => {
    if (method !== "thread/name/set") return call(method, params)
    writes.push(params)
    await release.promise
    target.name = (params as { name: string }).name
    return {}
  })
  const first = rename("t", " Backup retention ")
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  const second = rename("t", "Backup safety")
  await new Promise(resolve => setImmediate(resolve))
  release.resolve()
  const results = (await Promise.all([first, second])).map(r => r.json())
  expect(results.map(r => r.status)).toEqual(["saved", "conflict"])
  expect(results[1].current).toEqual({ projectId, threadId: "t", nativeName: "Backup retention", title: "Backup retention" })
  expect(writes).toEqual([{ threadId: "t", name: "Backup retention" }])
  expect(calls.every(m => ["thread/read", "thread/list", "thread/items/list"].includes(m))).toBe(true)
})

it("accepts an already current title during work without changing the turn", async () => {
  threads[6].status.type = "active"
  expect((await rename("cli-alias", "CLI title")).json()).toMatchObject({ status: "saved" })
  expect(calls).toEqual(["thread/read", "thread/list"])
})

it("rejects blank names, hidden targets and replaced directories before writing", async () => {
  expect((await rename("pwa", "  ")).statusCode).toBe(400)
  for (const id of ["archived", "foreign", "empty", "agent"]) {
    expect((await rename(id, "New")).statusCode).toBe(404)
  }
  renameSync(work, join(root, "old"))
  mkdirSync(work)
  expect((await rename("pwa", "New")).statusCode).toBe(409)
  expect(calls).not.toContain("thread/name/set")
})

it("reports uncertainty after a lost response even when the new title is visible", async () => {
  const call = rpc.call
  let writes = 0
  vi.spyOn(rpc, "call").mockImplementation(async (method, params) => {
    if (method !== "thread/name/set") return call(method, params)
    writes++
    threads[7].name = "New"
    throw new Error("private")
  })
  expect((await rename("pwa", "New")).json()).toEqual({
    status: "uncertain", current: { projectId, threadId: "pwa", title: "New", nativeName: "New" },
  })
  expect(writes).toBe(1)
})

it("uses the first input including image-only titles in selected metadata", async () => {
  const entry = thread("images", work, "cli", "")
  const first = message("first", "")
  first.items[0].content = [{ type: "localImage", path: "unread" }]
  entry.history.push(first, message("second", "Later"))
  threads.push(entry)
  const snap = await app.live.snapshot({ projectId, threadId: entry.id })
  expect(snap.selectedName?.title).toBe("Image")
})

it("resolves completed assistant text without taking a writer and stops repeated cursors", async () => {
  const target = { projectId, threadId: "pwa" }
  expect(await app.history.finalMessage(target, "first", "first-reply")).toBe("Response")
  expect(resumedIds).toEqual([])
  const call = rpc.call.bind(rpc)
  const loop = vi.spyOn(rpc, "call").mockImplementation(async (m, p) =>
    m === "thread/turns/list" ? { data: [], nextCursor: "loop" } : call(m, p))
  await expect(app.history.finalMessage(target, "first", "first-reply")).rejects.toThrow()
  expect(loop.mock.calls.filter(([m]) => m === "thread/turns/list")).toHaveLength(2)
})

it.each(["Native", null])("uses loaded turns for off-page title %s without another lookup", async name => {
  const hidden = thread("off-page", work, "cli")
  hidden.name = name
  hidden.preview = ""
  threads = [...Array.from({ length: 20 }, (_, i) => thread("row-" + i, work, "cli")), hidden]
  const target = { projectId, threadId: hidden.id }
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (method, params) => {
    if (method === "thread/items/list" && !(params as { turnId?: string }).turnId) {
      started.resolve()
      await blocked.promise
    }
    return call(method, params)
  })
  const pending = app.live.snapshot(target)
  try {
    const result = await Promise.race([pending, started.promise.then(() => null)])
    expect(result?.selectedName).toEqual({ ...target, title: name ?? "First message", nativeName: name })
    await app.history.resume(target)
    expect(resumedIds).toEqual([hidden.id])
  } finally { blocked.resolve(); await pending }
})

it("hands post-turn release to a sample until a new turn takes the subscription", async () => {
  const target = { projectId, threadId: "pwa" }
  await app.history.resume(target)
  const acquiring = app.history.sampleSource(target, rpc, null, () => true)
  await app.history.release(target)
  const lease = await acquiring
  expect(lease).toBeDefined()
  expect(released).toEqual([])
  await app.history.resume(target)
  await lease!.release()
  expect(released).toEqual([])
  await app.history.release(target)
  expect(released).toEqual(["pwa"])
})

it("transfers early completion while source verification is still pending", async () => {
  const target = { projectId, threadId: "pwa" }
  await app.history.resume(target)
  const blocked = Promise.withResolvers<void>()
  const read = rpc.call
  vi.spyOn(rpc, "call").mockImplementationOnce(async (method, params) => {
    await blocked.promise
    return read(method, params)
  })
  const acquiring = app.history.sampleSource(target, rpc, null, () => true)
  let transferred = false
  const cleanup = app.history.release(target).then(() => { transferred = true })
  try {
    await vi.waitFor(() => expect(transferred).toBe(true))
    expect(released).toEqual([])
  } finally {
    blocked.resolve()
    await cleanup
    await (await acquiring)?.release()
  }
  expect(released).toEqual(["pwa"])
})

it("keeps a different registration from taking the parent's early release", async () => {
  const target = { projectId, threadId: "pwa" }
  const other = { ...target, projectId: await register(join(work, "nested")) }
  await app.history.resume(target)
  const acquiring = app.history.sampleSource(other, rpc, null, () => true).catch(() => undefined)
  await app.history.release(target)
  expect(await acquiring).toBeUndefined()
  expect(released).toEqual(["pwa"])
})
