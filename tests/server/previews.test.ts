import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import type { Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import * as reader from "../../src/server/preview-file.js"

const origin = "https://example.test"
const html = "<h1>safe revision</h1>"
const marker = (file: string) => "[[codex-web-ui-preview:" + JSON.stringify({
  v: 1, file, sha256: createHash("sha256").update(html).digest("hex"), title: "Test",
}) + "]]"
let root: string, projectId: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let headers: Record<string, string>
let rpc: Rpc | null
let status: string, type: string
const post = (body = {}, h = headers) => app.inject({ method: "POST", url: "/api/previews/open", headers: h,
  payload: { projectId, threadId: "t", turnId: "turn", itemId: "answer", occurrence: 1, ...body } })
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "preview-route-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
  const directory = join(root, ".local", "visualizations", "t")
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, "two.html"), html)
  const session = app.projects.forSession("owner")
  projectId = (await session.register("Work", await session.preview(root, false))).id
  const token = randomBytes(32).toString("base64url")
  const digest = (v: string) => createHash("sha256").update(v).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("owner", digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  status = "completed"
  type = "agentMessage"
  rpc = { generation: "g", call: vi.fn(async (m: string, p: { cursor: string; threadId: string }) => {
    const thread = { id: p.threadId, source: "cli", cwd: p.threadId === "foreign" ? tmpdir() : root, ephemeral: false,
      updatedAt: 1, status: { type: "idle" }, preview: "message" }
    if (m === "thread/read") return { thread }
    if (m === "thread/list") return { data: [{ ...thread, id: "t", cwd: root }] }
    if (m === "thread/turns/list") return p.cursor ? { data: [{ id: "turn", status, itemsView: "summary", items: [] }] }
      : { data: [], nextCursor: "earlier" }
    if (m === "thread/items/list") return p.cursor ? { data: [{ turnId: "turn", item: { id: "answer", type,
      text: marker("one.html") + "\n\n" + marker("two.html") } }] } : { data: [], nextCursor: "second" }
    throw new Error("unexpected")
  }) } as unknown as Rpc
  vi.spyOn(app.runtime, "current", "get").mockImplementation(() => rpc)
  vi.spyOn(reader, "readPreview")
})
afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("serves only the requested verified revision as inert, private JSON", async () => {
  const response = await post()
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ html })
  expect(response.headers["content-type"]).toContain("application/json")
  expect(response.headers["cache-control"]).toBe("no-store")
  expect(response.headers["x-content-type-options"]).toBe("nosniff")
  expect(response.headers["referrer-policy"]).toBe("no-referrer")
  expect(reader.readPreview).toHaveBeenCalledOnce()
})
it("checks origin, CSRF, project and final assistant provenance before touching files", async () => {
  for (const h of [{ ...headers, origin: "https://bad.test" }, { ...headers, "x-csrf-token": "" }]) {
    expect((await post({}, h)).statusCode).toBe(403)
  }
  for (const body of [{ file: "two.html" }, { sha256: "x" }, { threadId: "foreign" }, { occurrence: 2 },
    { itemId: "missing" }, { turnId: "other" }]) expect((await post(body)).statusCode).toBeGreaterThanOrEqual(400)
  status = "inProgress"
  expect((await post()).statusCode).toBe(404)
  status = "completed"
  type = "userMessage"
  expect((await post()).statusCode).toBe(404)
  expect(reader.readPreview).not.toHaveBeenCalled()
})

it.each(["runtime", "session", "project"])("drops verified bytes after a changed %s", async kind => {
  vi.mocked(reader.readPreview).mockImplementationOnce(async () => {
    if (kind === "runtime") rpc = null
    if (kind === "session") db.exec("DELETE FROM sessions")
    if (kind === "project") db.exec("DELETE FROM projects")
    return html
  })
  const response = await post()
  expect(reader.readPreview).toHaveBeenCalled()
  expect(response.statusCode).toBeGreaterThanOrEqual(400)
  expect(response.body).not.toContain(html)
})

it.each(["thread/turns/list", "thread/items/list"])("rejects a matching page with a repeated cursor from %s", async method => {
  const call = rpc!.call
  rpc = { ...rpc!, async call(m, p) {
    const result = await call(m, p)
    return method === m ? { ...(result as object), nextCursor: "loop" } : result
  } }
  expect((await post()).statusCode).toBe(404)
  expect(reader.readPreview).not.toHaveBeenCalled()
})

it.each([20, 21])("bounds combined history pages when the match is on page %i", async last => {
  const call = rpc!.call
  let pages = 0
  rpc = { ...rpc!, async call(m, p) {
    if (m === "thread/turns/list") pages++
    if (m === "thread/items/list" && ++pages < last) return { data: [], nextCursor: String(pages) }
    return call(m, p)
  } }
  expect((await post()).statusCode).toBe(last === 20 ? 200 : 404)
  expect(pages).toBe(20)
})

it("bounds stalled preview lookups per child and leaves core history usable", async () => {
  const release = Promise.withResolvers<void>()
  const original = app.history.finalMessage
  const lookup = vi.spyOn(app.history, "finalMessage").mockImplementation(async (...args) => {
    await release.promise
    return original(...args)
  })
  const first = post().then(r => r.statusCode)
  await vi.waitFor(() => expect(lookup).toHaveBeenCalledOnce())
  const rest = [post(), ...Array.from({ length: 10 }, (_, i) => post({ itemId: "other-" + i }))]
    .map(request => request.then(r => r.statusCode))
  try {
    await vi.waitFor(() => expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(4))
    await app.history.check({ projectId, threadId: "t" })
    expect(lookup.mock.calls.length).toBe(4)
  } finally { release.resolve(); await Promise.all([first, ...rest]) }
  expect(await first).toBe(200)
  expect(await Promise.all(rest)).toEqual(Array(11).fill(404))
  expect((await post()).statusCode).toBe(200)
})
