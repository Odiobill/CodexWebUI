import { createHash, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

const origin = "https://example.test"
const url = "/api/projects"
let root: string
let folder: string
let busyId: string | undefined
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let headers: ReturnType<typeof device>

function device() {
  const token = randomBytes(32).toString("base64url")
  const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(token, digest(token), Date.now() + 86400000)
  return { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
}

function boot() {
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  app = buildApp(config, db, { busy: id => busyId === id })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codex-project-"))
  vi.stubEnv("HOME", root)
  folder = join(root, "work")
  mkdirSync(folder)
  busyId = undefined
  boot()
  headers = device()
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await app.close()
  db.close()
  if (existsSync(folder)) chmodSync(folder, 0o700)
  rmSync(root, { recursive: true, force: true })
})

function post(payload: object, suffix = "") {
  return app.inject({ method: "POST", url: url + suffix, headers, payload })
}

async function preview(path = folder, create = false) {
  const response = await post({ path, create }, "/preview")
  expect(response.statusCode).toBe(200)
  return response.json()
}

const confirm = (preview: object) => post({ name: "Work", preview })
const remove = (id: string) => app.inject({ method: "DELETE", url: url + "/" + id, headers })
const list = async () => (await app.inject({ url, headers })).json()

function replaceFolder() {
  renameSync(folder, folder + ".old")
  mkdirSync(folder)
}

it("rejects replaced targets and aliases", async () => {
  async function confirmAfterSwap() {
    const pending = await preview()
    replaceFolder()
    return (await confirm(pending)).statusCode
  }
  expect(await confirmAfterSwap()).toBe(409)
  const project = (await confirm(await preview())).json()
  async function registerAlias() {
    symlinkSync(folder, join(root, "link"))
    return (await confirm(await preview("~/link"))).statusCode
  }
  async function reopenReplacedDirectory() {
    replaceFolder()
    await app.close()
    db.close()
    boot()
    return (await list())[0]
  }
  async function removeBusyProject() {
    busyId = project.id
    return (await remove(project.id)).statusCode
  }
  expect(await registerAlias()).toBe(409)
  expect(await reopenReplacedDirectory()).toMatchObject({available:false})
  expect(await removeBusyProject()).toBe(409)
})

it("rejects invalid paths, files, missing parents and denied access", async () => {
  const file = join(root, "file")
  writeFileSync(file, "data")
  chmodSync(folder, 0)
  for (const path of ["work", "~other/work", "~", file, folder, join(root, "missing", "new")]) {
    expect((await post({ path, create: true }, "/preview")).statusCode).toBe(400)
  }
  expect((await post({ path: folder, create: false }, "/preview")).statusCode).toBe(400)
  chmodSync(folder, 0o700)
  expect((await post({ path: folder, create: true }, "/preview")).statusCode).toBe(400)
})

it("creates only the explicitly previewed child of the same parent", async () => {
  const child = join(folder, "child")
  expect((await post({ path: child, create: false }, "/preview")).statusCode).toBe(400)
  const pending = await preview("~/work/child", true)
  expect(pending).toEqual({ path: child, create: true, handle: expect.any(String) })
  expect(existsSync(child)).toBe(false)
  replaceFolder()
  expect((await confirm(pending)).statusCode).toBe(409)
  expect(existsSync(child)).toBe(false)
  const next = await preview(child, true)
  mkdirSync(child)
  expect((await confirm(next)).statusCode).toBe(409)
  rmSync(child, { recursive: true })
  expect((await confirm(await preview(child, true))).json()).toMatchObject({ path: child, available: true })
  expect(existsSync(child)).toBe(true)
})

it("binds the confirmed path and creation flag to a single session and expires previews", async () => {
  const pending = await preview()
  expect((await confirm({ ...pending, path: root })).statusCode).toBe(409)
  expect((await confirm({ ...pending, create: true })).statusCode).toBe(409)
  const other = await app.inject({
    method: "POST", url, headers: device(), payload: { name: "Work", preview: pending },
  })
  expect(other.statusCode).toBe(409)
  vi.setSystemTime(Date.now() + 600000)
  expect((await confirm(pending)).statusCode).toBe(409)
  expect(await list()).toEqual([])
})

it("rejects duplicate creation before touching a missing registered directory", async () => {
  const project = (await confirm(await preview())).json()
  rmSync(folder, { recursive: true })
  expect(await list()).toEqual([{ ...project, available: false }])
  const duplicate = await confirm(await preview(folder, true))
  expect(duplicate.statusCode).toBe(409)
  expect(existsSync(folder)).toBe(false)
})

it("rechecks directory access on confirmation and before use", async () => {
  const project = (await confirm(await preview())).json()
  const pending = await preview()
  chmodSync(folder, 0)
  const stale = await confirm(pending)
  expect(stale.statusCode).toBe(409)
  expect(stale.json()).toEqual({ code: "project", message: expect.any(String), retryable: false })
  await expect(app.projects.requireProject(project.id)).rejects.toMatchObject({ statusCode: 409 })
})

it("preserves the original name when a project has active work", async () => {
  const project = (await confirm(await preview())).json()
  busyId = project.id
  const response = await app.inject({
    method: "PATCH", url: url + "/" + project.id, headers, payload: { name: "Renamed" },
  })
  expect(response.statusCode).toBe(409)
  expect(await list()).toEqual([project])
})

it("keeps nested projects independent and removes only the registration", async () => {
  const child = join(folder, "child")
  mkdirSync(child)
  const file = join(child, "keep")
  writeFileSync(file, "data")
  const parent = (await confirm(await preview())).json()
  const nested = (await confirm(await preview(child))).json()
  const renamed = await app.inject({
    method: "PATCH", url: url + "/" + nested.id, headers, payload: { name: "Nested" },
  })
  expect(renamed.json()).toEqual({ ...nested, name: "Nested" })
  expect((await remove(parent.id)).statusCode).toBe(204)
  expect(existsSync(file)).toBe(true)
  expect(await list()).toEqual([renamed.json()])
  expect((await remove(parent.id)).statusCode).toBe(404)
})

it("requires fresh confirmation before reconnecting a replaced directory", async () => {
  const project = (await confirm(await preview())).json()
  const reconnect = (preview: object) => post({ preview }, "/" + project.id + "/reconnect")
  const stale = await preview()
  replaceFolder()
  await expect(app.projects.requireProject(project.id)).rejects.toMatchObject({ statusCode: 409 })
  expect((await reconnect(stale)).statusCode).toBe(409)
  expect((await reconnect(await preview(root))).statusCode).toBe(409)
  busyId = project.id
  expect((await reconnect(await preview())).statusCode).toBe(409)
  busyId = undefined
  expect((await reconnect(await preview())).json()).toEqual(project)
  expect(await app.projects.requireProject(project.id)).toEqual(project)
})

it("detects a retargeted symlink even when the previous directory survives", async () => {
  const alias = join(root, "link")
  symlinkSync(folder, alias)
  const pending = await preview(alias)
  expect(pending.path).toBe(folder)
  const registered = (await confirm(await preview(alias))).json()
  unlinkSync(alias)
  symlinkSync(root, alias)
  expect((await confirm(pending)).statusCode).toBe(409)
  expect(await list()).toEqual([{ ...registered, available: false }])
  const reconnect = await post({ preview: await preview(folder) }, "/" + registered.id + "/reconnect")
  expect(reconnect.json()).toEqual(registered)
  expect(await list()).toEqual([registered])
})

it("rejects malformed or unauthenticated project requests", async () => {
  expect((await app.inject(url)).statusCode).toBe(401)
  expect((await post({ path: folder, create: false, extra: true }, "/preview")).statusCode).toBe(400)
  expect((await post({ name: " ", preview: await preview() })).statusCode).toBe(400)
  expect((await app.inject({ method: "DELETE", url: url + "/id", headers: { origin, cookie: headers.cookie } })).statusCode).toBe(403)
})

it("cannot reuse a successful preview after removing its registration", async () => {
  const identity = await preview()
  const project = (await confirm(identity)).json()
  expect((await remove(project.id)).statusCode).toBe(204)
  expect((await confirm(identity)).statusCode).toBe(409)
  expect(await list()).toEqual([])
})
