import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

const origin = "https://example.test"
const password = "test password with spaces"
const day = 86400000
let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codex-owner-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
  app.post("/api/example", async () => ({ ok: true }))
})

afterEach(async () => {
  vi.useRealTimers()
  await app.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

async function owner(args: string[], lines: string[] = []) {
  const { runOwner } = await import("../../src/server/owner.js")
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} })
  const output = Object.assign(new PassThrough(), { isTTY: true })
  let text = ""
  output.on("data", chunk => {
    text += chunk.toString()
    if (lines.length) queueMicrotask(() => input.write(lines.shift() + "\n"))
  })
  await runOwner(args, db, { input, output })
  return text
}

const setPassword = () => owner(["password"], [password, password])

function login(value = password, source = origin) {
  return app.inject({ method: "POST", url: "/api/login", headers: { origin: source }, payload: { password: value } })
}

async function device() {
  const response = await login()
  expect(response.statusCode).toBe(200)
  const cookie = String(response.headers["set-cookie"]).split(";")[0]
  const { id, csrfToken } = response.json()
  return { id, cookie, csrfToken }
}

function session(cookie: string) {
  return app.inject({ url: "/api/session", headers: { cookie } })
}

it("denies unauthenticated owner routes while readiness stays public", async () => {
  expect((await app.inject({ method: "POST", url: "/api/example", headers: { origin } })).statusCode).toBe(401)
  expect((await app.inject("/api/session")).statusCode).toBe(401)
  expect((await app.inject("/ready")).statusCode).toBe(200)
  expect((await app.inject("/api/missing")).headers["cache-control"]).toBe("no-store")
})

it("rejects malformed or originless logins without issuing a cookie", async () => {
  const invalid = await app.inject({
    method: "POST", url: "/api/login", headers: { origin }, payload: { password, extra: true },
  })
  expect(invalid.statusCode).toBe(400)
  expect(invalid.headers["set-cookie"]).toBeUndefined()
  const missing = await app.inject({ method: "POST", url: "/api/login", payload: { password } })
  expect(missing.statusCode).toBe(403)
  expect(missing.headers["set-cookie"]).toBeUndefined()
})

it("requires a hidden confirmation and stores a fresh Argon2id salt on reset", async () => {
  await expect(owner(["password", password])).rejects.toThrow()
  await expect(owner(["password"], [password, "mismatch"])).rejects.toThrow()
  expect((await login()).statusCode).toBe(401)
  expect(await setPassword()).not.toContain(password)
  const hash = () => String(db.prepare("SELECT password_hash FROM owner").get()?.password_hash)
  const first = hash()
  expect(first).toMatch(/^\$argon2id\$/)
  await setPassword()
  expect(hash()).not.toBe(first)
})

it("issues a host-only opaque cookie and keeps credentials out of SQLite and logs", async () => {
  const logs: string[] = []
  const write = vi.spyOn(process.stdout, "write").mockImplementation(chunk => {
    logs.push(String(chunk))
    return true
  })
  try {
    await setPassword()
    const response = await login()
    const cookie = String(response.headers["set-cookie"])
    expect(cookie).toMatch(/^__Host-session=[\w-]{43};/)
    for (const flag of ["Path=/", "Secure", "HttpOnly", "SameSite=Strict", "Max-Age=2592000"]) {
      expect(cookie).toContain(flag)
    }
    expect(cookie).not.toMatch(/domain=/i)
    const token = cookie.split(";")[0].split("=")[1]
    const current = await session(cookie.split(";")[0])
    expect(current.json()).toEqual(response.json())
    expect(current.headers["cache-control"]).toBe("no-store")
    expect(current.headers["content-security-policy"]).toContain("img-src 'self' blob: data:")
    const stored = JSON.stringify(db.prepare("SELECT * FROM sessions").all())
    for (const secret of [token, password, current.json().csrfToken]) {
      expect(stored).not.toContain(secret)
      expect(logs.join("")).not.toContain(secret)
    }
  } finally {
    write.mockRestore()
  }
})

it("invalidates sessions at day 30", async () => {
  await setPassword()
  const start = Date.now()
  vi.setSystemTime(start)
  const first = await device()
  function validAfter(elapsed: number) {
    vi.setSystemTime(start + elapsed)
    return app.auth.valid(first.id)
  }
  expect(validAfter(30 * day - 1)).toBe(true)
  expect((await session(first.cookie)).statusCode).toBe(200)
  expect(validAfter(30 * 86400000)).toBe(false)
  expect((await session(first.cookie)).statusCode).toBe(401)
})

it("revokes both live sessions on password reset", async () => {
  await setPassword()
  const devices = [await device(), await device()]
  const statuses = () => Promise.all(devices.map(async item => (await session(item.cookie)).statusCode))
  expect(await statuses()).toEqual([200, 200])
  await setPassword()
  expect(await statuses()).toEqual([401, 401])
})

it("requires the exact origin and the current device nonce for mutations", async () => {
  await setPassword()
  expect((await login(password, origin + ".evil")).statusCode).toBe(403)
  const first = await device()
  const second = await device()
  const mutate = async (source: string, csrfToken?: string) => (await app.inject({
    method: "POST", url: "/api/example",
    headers: { origin: source, cookie: first.cookie, ...(csrfToken && { "x-csrf-token": csrfToken }) },
  })).statusCode
  const mutateWithForeignOrigin = () => mutate(origin + ".evil", first.csrfToken)
  const mutateWithoutCsrf = () => mutate(origin)
  expect(await mutateWithForeignOrigin()).toBe(403)
  expect(await mutateWithoutCsrf()).toBe(403)
  expect(await mutate(origin, second.csrfToken)).toBe(403)
  expect(await mutate(origin, first.csrfToken)).toBe(200)
})

it("revokes only the chosen session over SSH or logout", async () => {
  await setPassword()
  const first = await device()
  const second = await device()
  const list = await owner(["sessions"])
  expect(list).toContain(first.id)
  expect(list).toContain(second.id)
  expect(list).not.toContain(first.cookie.split("=")[1])
  await owner(["revoke", first.id])
  expect((await session(first.cookie)).statusCode).toBe(401)
  expect((await session(second.cookie)).statusCode).toBe(200)
  const logout = await app.inject({
    method: "POST", url: "/api/logout",
    headers: { origin, cookie: second.cookie, "x-csrf-token": second.csrfToken },
  })
  expect(logout.statusCode).toBe(204)
  expect(logout.headers["set-cookie"]).toContain("Max-Age=0")
  expect((await session(second.cookie)).statusCode).toBe(401)
})

it("limits failed logins to five per minute and recovers", async () => {
  await setPassword()
  const start = Date.now()
  vi.setSystemTime(start)
  async function sixthFailedLogin() {
    for (let i = 0; i < 5; i++) expect((await login("wrong")).statusCode).toBe(401)
    return (await login("wrong")).statusCode
  }
  expect(await sixthFailedLogin()).toBe(429)
  vi.setSystemTime(start + 60000)
  expect((await login()).statusCode).toBe(200)
})

it("isolates only the content-free preview bootstrap and keeps application restrictions", async () => {
  const shell = await app.inject({ url: "/preview-shell" })
  expect(shell.statusCode).toBe(200)
  expect(shell.headers["cache-control"]).toBe("no-store")
  expect(shell.headers["referrer-policy"]).toBe("no-referrer")
  expect(shell.headers["x-content-type-options"]).toBe("nosniff")
  expect(shell.headers["permissions-policy"]).toContain("camera=()")
  const csp = shell.headers["content-security-policy"]
  for (const rule of ["default-src 'none'", "sandbox allow-scripts", "frame-ancestors 'self'", "form-action 'none'",
    "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "base-uri 'none'"]) expect(csp).toContain(rule)
  expect(csp).not.toContain("allow-same-origin")
  const policy = (await app.inject({ url: "/ready" })).headers["content-security-policy"]
  expect(policy).toContain("frame-ancestors 'none'")
  expect(policy).not.toContain("unsafe-inline")
})

it("rejects an old stop after a worker starts another turn", async () => {
  await setPassword()
  const first = await device()
  const second = await device()
  const projects = app.projects.forSession(first.id)
  const project = await projects.register("Work", await projects.preview(root, false))
  const target = { projectId: project.id, threadId: "main" }
  const childId = "worker"
  const firstTurn = "one"
  const interrupts: unknown[] = []
  const rpc = {
    generation: "g", reply: vi.fn(), replyError: vi.fn(), onFrame: () => () => {}, async close() {},
    async call(method: string, params: unknown) {
      if (method === "turn/interrupt") return interrupts.push(params)
      const { threadId: id } = params as { threadId: string }
      return { thread: { id, sessionId: "s", cwd: root, parentThreadId: id === childId ? "main" : null,
        source: id === childId ? { subAgent: { thread_spawn: { parent_thread_id: "main", depth: 1 } } } : "cli" } }
    },
  }
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(rpc)
  const notify = (method: string, params: unknown) => app.agents.observe(rpc, { kind: "notification", method, params })
  app.agents.root(rpc, target, "parent-turn")
  notify("item/completed", { threadId: "main", turnId: "parent-turn",
    item: { type: "subAgentActivity", kind: "started", agentThreadId: childId } })
  notify("turn/started", { threadId: childId, turn: { id: firstTurn, status: "inProgress" } })
  await app.agents.verify(rpc, childId, firstTurn)
  const { agentToken, turnToken } = app.agents.activity()[0].agents[0]
  const payload = { ...target, generation: rpc.generation, agentToken, turnToken }
  const stop = (session: typeof first, overrides = {}, headers = {}) => app.inject({
    method: "POST", url: "/api/agents/stop", payload: { ...payload, ...overrides },
    headers: { origin, cookie: session.cookie, "x-csrf-token": session.csrfToken, ...headers },
  })
  expect((await stop(first, {}, { cookie: "" })).statusCode).toBe(401)
  expect((await stop(first, {}, { origin: origin + ".evil" })).statusCode).toBe(403)
  expect((await stop(first, {}, { "x-csrf-token": second.csrfToken })).statusCode).toBe(403)
  expect((await stop(first, { childId })).statusCode).toBe(400)
  for (const forged of [{ threadId: childId }, { projectId: "other" }, { generation: "old" }, { agentToken: turnToken }]) {
    expect((await stop(first, forged)).statusCode).toBe(409)
  }
  expect(interrupts).toEqual([])
  const responses = await Promise.all([stop(first), stop(second)])
  expect(responses.map(r => r.statusCode).sort()).toEqual([204, 409])
  expect(app.agents.activity()[0].agents[0].state).toBe("stopping")
  notify("turn/completed", { threadId: childId, turn: { id: firstTurn, status: "interrupted" } })
  notify("turn/started", { threadId: childId, turn: { id: "two", status: "inProgress" } })
  await app.agents.verify(rpc, childId, "two")
  expect(app.agents.activity()[0].agents[0]).toMatchObject({ agentToken, state: "working" })
  const stale = await stop(second)
  expect(stale.statusCode).toBe(409)
  expect(interrupts).toEqual([{ threadId: childId, turnId: firstTurn }])
  expect(rpc.reply).not.toHaveBeenCalled()
  expect(rpc.replyError).not.toHaveBeenCalled()
})
