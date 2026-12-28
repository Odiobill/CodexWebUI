import { createHash, randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32 } from "node:zlib"
import sharp from "sharp"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import WebSocket from "ws"
import { buildApp } from "../../src/server/app.js"
import type { Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { createOperations } from "../../src/server/operations.js"
import { openStore } from "../../src/server/store.js"

const origin = "https://example.test"
const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer()
const inline = (data: Buffer, format = "png") => "data:image/" + format + ";base64," + data.toString("base64")

// A private ancillary PNG chunk pads the fixture without corrupting its checksum or end marker.
function padded(size: number) {
  if (size <= png.length) return png
  const chunk = Buffer.alloc(size - png.length)
  chunk.writeUInt32BE(chunk.length - 12)
  chunk.write("paDd", 4)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)])
}

let app: ReturnType<typeof buildApp>
let db: ReturnType<typeof openStore>
let root: string, projectId: string
let headers: Record<string, string>
let content: unknown[]
let history: unknown[]
let starts: number
let historyLimits: number[]
let preview: string

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-images-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
  const owner = app.projects.forSession("owner")
  projectId = (await owner.register("A", await owner.preview(root, false))).id
  const token = randomBytes(32).toString("base64url")
  const digest = (s: string) => createHash("sha256").update(s).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(randomUUID(), digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  content = []
  history = []
  historyLimits = []
  starts = 0
  preview = "Task"
  const thread = { id: "t", source: "cli", cwd: root, updatedAt: 1, ephemeral: false, status: { type: "idle" }, get preview() { return preview } }
  const child: Rpc = {
    generation: "g", reply() {}, replyError() {}, onFrame: () => () => {}, async close() {},
    async call(method, params) {
      if (method === "thread/items/list") return { data: [] }
      if (method === "thread/list") return { data: [thread] }
      if (method === "thread/turns/list") {
        const { limit, cursor } = params as { limit: number; cursor: string | null }
        historyLimits.push(limit)
        const offset = Number(cursor ?? 0)
        return { data: history.slice(offset, offset + limit),
          nextCursor: offset + limit < history.length ? String(offset + limit) : null }
      }
      if (method === "thread/unsubscribe") return { status: "unsubscribed" }
      if (method === "thread/start") starts++
      if (method === "turn/start" || method === "turn/steer") {
        content = (params as { input: unknown[] }).input
        const turn = { id: "run", status: "inProgress", items: [{ id: "msg", type: "userMessage", content }] }
        history = [turn]
        return method === "turn/start" ? { turn } : { turnId: turn.id }
      }
      return { thread }
    },
  }
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(child)
})

afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

async function submit(images: Buffer[], options = {}, auth = headers) {
  const form = new FormData()
  form.append("send", JSON.stringify({ projectId, text: "Look", opId: randomUUID(), ...options }))
  for (const data of images) form.append("image", new Blob([new Uint8Array(data)], { type: "image/png" }), "fake.png")
  const request = new Response(form)
  const response = await app.inject({ method: "POST", url: "/api/turns",
    headers: { ...auth, "content-type": request.headers.get("content-type")! }, payload: Buffer.from(await request.arrayBuffer()) })
  return response.statusCode
}
const submitImages = (count: number, size: number) => submit(Array(count).fill(padded(size)))
const mislabeledSvg = () => submit([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')])

it("enforces count, format and byte boundaries", async () => {
  expect(await submitImages(4,10*1024*1024)).toBe(200)
  expect(await submitImages(5,1)).toBe(413)
  expect(await submitImages(1,10*1024*1024+1)).toBe(413)
  expect(await mislabeledSvg()).toBe(415)
  expect(await submit([png], { threadId: "t", expectedTurnId: "run" })).toBe(413)
})

it("applies authentication and CSRF before parsing, and refuses invalid or oversized fields and empty first prompts", async () => {
  expect(await submit([png], {}, { origin })).toBe(401)
  expect(await submit([png], {}, { origin, cookie: headers.cookie })).toBe(403)
  expect(await submit([png], { text: "  " })).toBe(400)
  expect(await submit([png], { text: "a".repeat(256 * 1024) })).toBe(413)
  expect(await submit([png], { images: [{ type: "image", url: "https://bad" }] })).toBe(400)
  expect((await app.inject({ method: "POST", url: "/api/turns", headers,
    payload: { projectId, text: "look", opId: randomUUID(), images: [{ type: "image", url: inline(png) }] } })).statusCode).toBe(400)
  expect(starts).toBe(0)
})

it("requires a real first prompt even when given the ID of an existing empty thread", async () => {
  preview = ""
  expect(await submit([png], { threadId: "t", text: " " })).toBe(400)
  expect(content).toEqual([])
})

it("refuses truncated, damaged, and excessive-pixel images before opening a thread", async () => {
  expect(await submit([png.subarray(0, -4)])).toBe(415)
  const damaged = Buffer.from(png)
  damaged[65] ^= 1
  expect(await submit([damaged])).toBe(415)
  const huge = Buffer.from(png)
  huge.writeUInt32BE(50000, 16)
  huge.writeUInt32BE(50000, 20)
  huge.writeUInt32BE(crc32(huge.subarray(12, 29)), 29)
  expect(await submit([huge])).toBe(413)
  expect(starts).toBe(0)
})

it("detects formats from bytes and binds the images to the operation, including image-only steering", async () => {
  const jpeg = await sharp(png).jpeg().toBuffer()
  const webp = await sharp(png).webp().toBuffer()
  const opId = randomUUID()
  expect(await submit([jpeg, webp], { opId, draftReviewer: "user" })).toBe(200)
  expect(content).toEqual([{ type: "text", text: "Look" }, { type: "image", url: inline(jpeg, "jpeg") },
    { type: "image", url: inline(webp, "webp") }])
  expect(await submit([png], { opId, draftReviewer: "user" })).toBe(409)
  expect(await submit([jpeg, webp], { opId, draftReviewer: "auto_review" })).toBe(409)
  expect(await submit([png], { text: "", threadId: "t", expectedTurnId: "run" })).toBe(200)
  expect(content).toEqual([{ type: "image", url: inline(png) }])
  expect(JSON.stringify(db.prepare("SELECT * FROM operations").all())).not.toContain("base64")
})

it.each(["re-registration", "pruning"])("bounds native frames and HTTP history after %s", async scenario => {
  const operations = createOperations(db)
  const target = { projectId, threadId: "t" }
  const image = { type: "image" as const, url: inline(padded(10 * 1024 * 1024)) }
  const images = [image, image, image]
  history = ["newer", "older"].map(id => {
    const opId = randomUUID()
    operations.begin({ opId, ...target, text: "Look", images }, "g")
    operations.save(opId, "start", "accepted", target.threadId, id)
    return { id, status: "completed", items: [{ id: "msg-" + id, type: "userMessage", content: images }] }
  })
  if (scenario === "re-registration") {
    expect((await app.inject({ method: "DELETE", url: "/api/projects/" + projectId, headers })).statusCode).toBe(204)
    const owner = app.projects.forSession("owner")
    target.projectId = (await owner.register("A", await owner.preview(root, false))).id
    expect(target.projectId).not.toBe(projectId)
  } else {
    db.exec("UPDATE operations SET settledAt=0")
    operations.begin({ opId: randomUUID(), projectId, text: "Next" }, "g")
    expect(db.prepare("SELECT * FROM operations WHERE threadId='t'").all()).toHaveLength(0)
  }
  const latest = await app.history.read(target)
  expect(historyLimits).toEqual([1])
  expect(latest.items.map(turn => turn.id)).toEqual(["newer"])
  expect(latest.items[0].items[0].images).toHaveLength(3)
  expect(latest.items[0].items[0].images?.every(url => url === image.url)).toBe(true)
  expect(latest.next).toBeTruthy()
  const older = await app.history.read(target, latest.next!)
  expect(historyLimits).toEqual([1, 1])
  expect(older.items.map(turn => turn.id)).toEqual(["older"])
  expect(older.next).toBeNull()
})

it("returns the unconsumed cursor when the next turn would overflow an otherwise small page", async () => {
  const image = { type: "image", url: inline(padded(10 * 1024 * 1024)) }
  history = [2, 3].map(count => ({ id: String(count), status: "completed", items: [
    { type: "userMessage", id: "m" + count, content: Array(count).fill(image) },
  ] }))
  const target = { projectId, threadId: "t" }
  const first = await app.history.read(target)
  expect(first.items.map(turn => turn.id)).toEqual(["2"])
  expect(first.next).toBeTruthy()
  const second = await app.history.read(target, first.next!)
  expect(second.items.map(turn => turn.id)).toEqual(["3"])
  expect(second.next).toBeNull()
})

it("keeps a large image off live sockets while restoring it on authenticated history refresh", async () => {
  const address = await app.listen({ host: "127.0.0.1", port: 0 })
  const ws = new WebSocket(address.replace(/^http/, "ws") + "/api/live", { origin, headers: { cookie: headers.cookie } })
  const frames: string[] = []
  ws.on("message", data => frames.push(data.toString()))
  await once(ws, "open")
  const image = padded(3 * 1024 * 1024)
  expect(await submit([image])).toBe(200)
  await vi.waitFor(() => expect(frames.some(frame => frame.includes('"msg"'))).toBe(true))
  expect(frames.join("")).not.toContain("base64")
  expect(ws.readyState).toBe(WebSocket.OPEN)
  const result = await app.inject({ url: "/api/snapshot", headers, query: { projectId, threadId: "t" } })
  expect(result.statusCode).toBe(200)
  expect(result.json().turns.items[0].items[0].images[0] === inline(image)).toBe(true)
  expect(JSON.stringify(result.json().partials)).not.toContain("base64")
  ws.close()
})

it("only passes fully decoded inline history images with matching media types", async () => {
  history = [{ id: "run", status: "completed", items: [{ id: "u", type: "userMessage", content: [
    { type: "localImage", path: "/secret" }, { type: "image", url: "https://bad" },
    { type: "image", url: inline(png.subarray(0, -20)) }, { type: "image", url: inline(png, "jpeg") },
    { type: "image", url: inline(png) },
  ] }] }]
  const result = await app.inject({ url: "/api/projects/" + projectId + "/threads/t", headers })
  expect(result.json().items[0].items[0].images).toEqual([null, null, null, null, inline(png)])
})

it("binds multipart sends to the reviewed default and the original operation", async () => {
  app.preferences.set({ key: "reviewer", revision: 0, choice: "user" })
  expect(await submit([png], { defaultReviewerRevision: 0 })).toBe(409)
  expect(starts).toBe(0)
  const opId = randomUUID()
  expect(await submit([png], { opId, defaultReviewerRevision: 1 })).toBe(200)
  expect(await submit([png], { opId, defaultReviewerRevision: 0 })).toBe(409)
  expect(starts).toBe(1)
})
