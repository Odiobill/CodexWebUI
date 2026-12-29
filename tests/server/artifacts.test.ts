import { createHash, randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import sharp from "sharp"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import * as reader from "../../src/server/artifact-file.js"
import type { Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import { previewLimit } from "../../src/shared/preview.js"
import { targetDigest, type ArtifactRequest } from "../../src/shared/artifacts.js"

const origin = "https://example.test"
const html = "\uFEFF<script>secret()</script>"
const marker = JSON.stringify({ v: 1, file: "demo.html", sha256: createHash("sha256").update(html).digest("hex"), title: "Test" })
const prefix = "/api/artifacts/"
let root: string, text: string, preview: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let headers: Record<string, string>
let input: ArtifactRequest
let rpc: Rpc | null
let visible: boolean

function start() {
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
  vi.spyOn(app.runtime, "current", "get").mockImplementation(() => rpc)
}

async function restart() {
  await app.close()
  db.close()
  start()
}

async function register() {
  const session = app.projects.forSession("owner")
  return (await session.register("Work", await session.preview(root, false))).id
}

const resolve = (changes = {}, h = headers) => app.inject({ method: "POST", url: prefix + "resolve",
  headers: h, payload: { ...input, ...changes } })
const get = (id: string, h = headers) => app.inject({ url: prefix + id, headers: h })
const open = (id: string) => app.inject({ url: prefix + id + "/open", headers, method: "POST" })
async function bookmark(changes = {}): Promise<string> {
  const response = await resolve(changes)
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ id: expect.stringMatching(/^[\w-]{32}$/) })
  return response.json().id
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "artifact-route-"))
  text = "[Design](design.md) [Plan](plan.txt)\n\n[[codex-web-ui-preview:" + marker + "]]"
  writeFileSync(join(root, "design.md"), "# Sensitive")
  writeFileSync(join(root, "plan.txt"), "Next")
  const dir = join(root, ".local", "visualizations", "t")
  mkdirSync(dir, { recursive: true })
  preview = join(dir, "demo.html")
  writeFileSync(preview, html)
  visible = true
  const thread = { id: "t", source: "cli", cwd: root, ephemeral: false, updatedAt: 1, status: { type: "idle" }, preview: "" }
  rpc = { call: async (method: string) => {
    if (method === "thread/read") return { thread }
    if (method === "thread/list") return { data: visible ? [thread] : [] }
    if (method === "thread/turns/list") return { data: [{ id: "turn", status: "completed", itemsView: "full",
      items: [{ id: "answer", type: "agentMessage", text }] }] }
    throw Error("Unexpected RPC")
  } } as unknown as Rpc
  start()
  const token = randomBytes(32).toString("base64url")
  const digest = (v: string) => createHash("sha256").update(v).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("owner", digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  input = { projectId: await register(), threadId: "t", turnId: "turn", itemId: "answer", occurrence: 0,
    kind: "file", expectedDigest: await targetDigest("file", "design.md") }
})
afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("keeps stable authorized links across restart and reads current bytes", async () => {
  db.exec(`DROP TRIGGER IF EXISTS invalidate_artifacts; DROP TABLE IF EXISTS artifacts;
    ALTER TABLE owner_settings DROP COLUMN naming_model;
    ALTER TABLE owner_settings DROP COLUMN predictions_enabled;
    ALTER TABLE owner_settings DROP COLUMN predictions_revision;
    ALTER TABLE owner_settings DROP COLUMN predictions_model;
    PRAGMA user_version=8`)
  await restart()
  const [first, second] = await Promise.all([bookmark(), bookmark()])
  expect(first).toBe(second)
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(10)
  const plan = await bookmark({ occurrence: 1, expectedDigest: await targetDigest("file", "plan.txt") })
  expect(plan).not.toBe(first)
  expect((await get(plan)).json()).toEqual({ name: "plan.txt", kind: "text", text: "Next" })
  expect((await get(first)).json()).toEqual({ name: "design.md", kind: "markdown", text: "# Sensitive" })
  expect(db.prepare("SELECT * FROM artifacts WHERE id=?").get(first)).toEqual({ id: first, ...input })
  await restart()
  writeFileSync(join(root, "design.md"), "# Edited")
  expect(await bookmark()).toBe(first)
  expect((await get(first)).json().text).toBe("# Edited")
  const file = await get(first + "/download")
  expect(file.rawPayload).toEqual(Buffer.from("# Edited"))
  expect(file.headers).toMatchObject({ "cache-control": "no-store", "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff", "content-disposition": expect.stringMatching(/^attachment;.*design.md/),
    "content-security-policy": expect.stringContaining("sandbox") })
  expect((await open(first)).statusCode).toBe(404)
})

it("refuses stale destinations, wrong coordinates, client paths and unauthenticated access", async () => {
  const id = await bookmark()
  const unsigned = await get(id, {})
  expect(unsigned.statusCode).toBe(401)
  expect(unsigned.headers).toMatchObject({ "cache-control": "no-store", "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff" })
  expect((await resolve({}, { ...headers, "x-csrf-token": "" })).statusCode).toBe(403)
  expect((await resolve({}, { ...headers, origin: "https://bad.test" })).statusCode).toBe(403)
  expect((await resolve({ path: "design.md" })).statusCode).toBe(400)
  for (const changes of [{ threadId: "other" }, { turnId: "wrong" }, { itemId: "bad" }, { occurrence: 1 },
    { projectId: "missing" }, { kind: "preview" }]) expect((await resolve(changes)).statusCode).toBe(404)
  text = "[Design](plan.txt)"
  expect((await resolve()).statusCode).toBe(404)
  expect((await get(id)).statusCode).toBe(404)
  expect((await get(id + "/download")).statusCode).toBe(404)
  expect(await bookmark({ expectedDigest: await targetDigest("file", "plan.txt") })).not.toBe(id)
})

it("returns only metadata until consent and binds all preview operations to verified bytes", async () => {
  const id = await bookmark({ kind: "preview", expectedDigest: await targetDigest("preview", marker) })
  expect((await get(id)).json()).toEqual({ kind: "preview", name: "demo.html" })
  expect((await open(id)).json()).toEqual({ html })
  expect((await get(id + "/download")).rawPayload).toEqual(Buffer.from(html))
  writeFileSync(preview, "changed")
  for (const result of [await open(id), await get(id), await get(id + "/download")]) expect(result.statusCode).toBe(404)
})

it("permanently invalidates mappings on project replacement or removal and re-add", async () => {
  const id = await bookmark()
  db.exec("UPDATE projects SET name='Other'")
  expect(await bookmark()).toBe(id)
  const inode = db.prepare("SELECT inode FROM projects").get()!.inode
  db.exec("UPDATE projects SET inode='changed'")
  db.prepare("UPDATE projects SET inode=?").run(inode)
  expect((await get(id)).statusCode).toBe(404)
  const fresh = await bookmark()
  db.exec("DELETE FROM projects")
  await register()
  expect((await get(fresh)).statusCode).toBe(404)
  expect(db.prepare("SELECT * FROM artifacts").all()).toEqual([])
})

it("sanitizes errors, allows retry during outages and stores no failed resolutions", async () => {
  writeFileSync(join(root, "design.md"), "-----BEGIN PRIVATE KEY-----")
  const result = await resolve()
  expect(result.statusCode).toBe(415)
  expect(result.body).not.toMatch(/PRIVATE|design|artifact-route-/)
  writeFileSync(join(root, "design.md"), Buffer.alloc(2 * 1024 * 1024 + 1))
  expect((await resolve()).statusCode).toBe(413)
  expect(db.prepare("SELECT * FROM artifacts").all()).toEqual([])
  rpc = null
  const offline = await resolve()
  expect(offline.statusCode).toBe(503)
  expect(offline.json().retryable).toBe(true)
})

it.each(["session", "runtime", "thread", "project", "mapping"])("withholds prepared downloads on changed %s", async kind => {
  const id = await bookmark()
  const read = reader.readArtifact
  vi.spyOn(reader, "readArtifact").mockImplementationOnce(async (...args) => {
    const file = await read(...args)
    if (kind === "session") db.exec("DELETE FROM sessions")
    if (kind === "runtime") rpc = null
    if (kind === "thread") visible = false
    if (kind === "project") db.exec("UPDATE projects SET inode='changed'")
    if (kind === "mapping") db.exec("DELETE FROM artifacts")
    return file
  })
  const result = await get(id + "/download")
  expect(result.statusCode).toBe(kind === "session" ? 401 : kind === "runtime" ? 503 : 404)
  expect(result.body).not.toContain("Sensitive")
})

it("rechecks membership before releasing file-specific errors", async () => {
  vi.spyOn(reader, "readArtifact").mockImplementationOnce(async () => {
    visible = false
    throw new reader.ArtifactFileError(413)
  })
  expect((await resolve()).statusCode).toBe(404)
  expect(visible).toBe(false)
})

it("renders a validated image but keeps ordinary HTML download-only", async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer()
  writeFileSync(join(root, "picture.png"), png)
  writeFileSync(join(root, "page.html"), html)
  text = "[Photo](picture.png) [Page](page.html)"
  const image = await bookmark({ expectedDigest: await targetDigest("file", "picture.png") })
  expect((await get(image)).json()).toEqual({ name: "picture.png", kind: "image",
    dataUrl: "data:image/png;base64," + png.toString("base64") })
  const page = await bookmark({ occurrence: 1, expectedDigest: await targetDigest("file", "page.html") })
  expect((await get(page)).json()).toEqual({ name: "page.html", kind: "download" })
  expect((await open(page)).statusCode).toBe(404)
  const download = await get(page + "/download")
  expect(download.rawPayload).toEqual(Buffer.from(html))
  expect(download.headers["content-disposition"]).toMatch(/^attachment;/)
  expect(download.headers["content-security-policy"]).toContain("default-src 'none'")
})

it.each([413, 415])("reports %s for an invalid preview before bookmarking", async status => {
  const bytes = status === 413 ? Buffer.alloc(previewLimit + 1) : Buffer.from([255])
  writeFileSync(preview, bytes)
  const invalid = JSON.stringify({ ...JSON.parse(marker), sha256: createHash("sha256").update(bytes).digest("hex") })
  text = text.replace(marker, invalid)
  const result = await resolve({ kind: "preview", expectedDigest: await targetDigest("preview", invalid) })
  expect(result.statusCode).toBe(status)
  expect(result.json().retryable).toBe(false)
})

it("reports a retryable history outage without exposing upstream details", async () => {
  const id = await bookmark()
  vi.spyOn(rpc!, "call").mockRejectedValueOnce(new Error("private upstream error"))
  const result = await get(id)
  expect(result.statusCode).toBe(503)
  expect(result.json().retryable).toBe(true)
  expect(result.body).not.toContain("private upstream error")
})
