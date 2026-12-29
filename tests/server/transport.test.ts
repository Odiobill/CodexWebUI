import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hash } from "argon2"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { clientInfo } from "../../src/server/codex/protocol.js"
import { connect, type Frame, type Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import { pwdScope } from "../fixtures/approval.js"

const origin = "https://example.test"
let root: string
let config: ReturnType<typeof readConfig>
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
const connections: Rpc[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codex-transport-"))
  const codexPath = join(root, "fake codex.mjs")
  copyFileSync(new URL("../fixtures/fake-codex.mjs", import.meta.url), codexPath)
  config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state"), CODEX_PATH: codexPath })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
})

afterEach(async () => {
  await app.close()
  await Promise.all(connections.splice(0).map(rpc => rpc.close()))
  db.close()
  rmSync(root, { recursive: true, force: true })
})

async function open() {
  const rpc = await connect(config)
  connections.push(rpc)
  return rpc
}

it("identifies package, root lock entry and App Server client as 0.5.0", async () => {
  const rpc = await open()
  expect(await rpc.call("fixture/clientVersion", {})).toBe("0.5.0")
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
  const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"))
  expect([pkg.version, lock.version, lock.packages[""].version, clientInfo.version])
    .toEqual(["0.5.0", "0.5.0", "0.5.0", "0.5.0"])
})

it("matches split, reversed replies and invalidates on exit", async () => {
  const original = await open()
  const reversedCalls = () => Promise.all([original.call("first", {}), original.call("second", {})])
  expect(await reversedCalls()).toEqual(["first","second"])
  const initializations = await original.call("initializations", {})
  expect(initializations).toBe(1)
  const frames: Frame[] = []
  original.onFrame(frame => frames.push(frame))
  const outstanding = original.call("exit", {})
  await expect(outstanding).rejects.toMatchObject({code:"runtime_lost"})
  expect(frames).toEqual([{ kind: "exit" }])
  const restarted = await open()
  expect(restarted.generation).not.toBe(original.generation)
  expect(() => original.reply("question", {})).toThrow()
})

it("delivers requests and notifications and accepts one response", async () => {
  const rpc = await open()
  const frames: Frame[] = []
  const unsubscribe = rpc.onFrame(frame => {
    frames.push(frame)
    if (frame.kind === "request") rpc.reply(frame.id, { answer: true })
  })
  expect(await rpc.call("ask", {})).toEqual({ answer: true })
  unsubscribe()
  expect(frames).toEqual([
    { kind: "notification", method: "progress", params: { count: 1 } },
    { kind: "request", method: "question", params: {}, id: "question" },
  ])
  expect(() => rpc.reply("question", {})).toThrow()
})

it("returns a JSON-RPC error for an unsupported request", async () => {
  const rpc = await open()
  rpc.onFrame(frame => {
    if (frame.kind === "request") rpc.replyError(frame.id, -32601, "Unsupported")
  })
  expect(await rpc.call("ask", {})).toEqual({ code: -32601, message: "Unsupported" })
})

const startupFrames: Frame[] = [
  { kind: "request", method: "question", params: {}, id: "startup" },
  { kind: "notification", method: "progress", params: { count: 1 } },
]

it("forwards a request in the same write as the account reply after startup", async () => {
  writeFileSync(config.codexPath + ".startup", "")
  const frames: Frame[] = []
  const active: boolean[] = []
  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") return
    active.push(app.runtime.current === rpc)
    frames.push(frame)
  })
  await app.runtime.retry()
  expect(frames).toEqual(startupFrames)
  expect(active).toEqual([true, true])
})

it.each(["private project secret", "Sign in over SSH as the service user with codex login, then retry."])(
  "isolates startup and live subscriber errors without exposing their messages (%s)", async message => {
    writeFileSync(config.codexPath + ".startup", "")
    const diagnostics = vi.spyOn(console, "error").mockImplementation(() => {})
    const frames: Frame[] = []
    const fail = () => { throw new Error(message) }
    app.runtime.onFrame(fail)
    app.runtime.onFrame(frame => frames.push(frame))
    try {
      await app.runtime.retry()
      const rpc = app.runtime.current!
      expect(app.runtime.status).toEqual({ generation: rpc.generation, message: "Connected" })
      expect(frames).toEqual(startupFrames)
      rpc.onFrame(fail)
      const direct: Frame[] = []
      rpc.onFrame(frame => direct.push(frame))
      expect(await rpc.call("status", {})).toBe(true)
      expect(direct).toEqual([frames[2]])
      expect(frames[2]).toMatchObject({ method: "remoteControl/status/changed" })
      expect(app.runtime.current).toBe(rpc)
      await app.runtime.close()
      expect(frames.at(-1)).toEqual({ kind: "exit" })
      expect(direct.at(-1)).toEqual({ kind: "exit" })
      expect(diagnostics.mock.calls).toEqual(Array(6).fill(["Codex frame subscriber failed"]))
    } finally {
      diagnostics.mockRestore()
    }
  },
)

it("keeps startup requests for the first direct subscriber and bounds the startup buffer", async () => {
  writeFileSync(config.codexPath + ".startup", "")
  const rpc = await open()
  const frames: Frame[] = []
  rpc.onFrame(frame => frames.push(frame))
  expect(frames).toEqual(startupFrames)
  writeFileSync(config.codexPath + ".flood", "")
  await expect(connect(config)).rejects.toThrow("Check the Codex installation")
})

it("accepts timestamped native notifications", async () => {
  const rpc = await open()
  const frames: Frame[] = []
  rpc.onFrame(frame => frames.push(frame))
  expect(await rpc.call("status", {})).toBe(true)
  expect(frames).toEqual([{
    kind: "notification", method: "remoteControl/status/changed", params: { status: "disabled" },
  }])
})

it("drains the last response and notification before reporting child exit", async () => {
  const rpc = await open()
  const frames: Frame[] = []
  const pending = Promise.withResolvers<unknown>()
  rpc.onFrame(frame => {
    frames.push(frame)
    if (frame.kind === "notification" && frame.method === "finishing") {
      void rpc.call("hold", {}).catch(pending.resolve)
    }
  })
  expect(await rpc.call("final", {})).toBe(true)
  expect(await pending.promise).toMatchObject({ code: "runtime_lost" })
  await vi.waitFor(() => expect(frames).toEqual([
    { kind: "notification", method: "finishing", params: undefined },
    { kind: "notification", method: "finished", params: undefined },
    { kind: "exit" },
  ]))
})

it("bounds pending calls and rejects them all on shutdown", async () => {
  const rpc = await open()
  const calls = Array.from({ length: 256 }, () => rpc.call("hold", {}))
  const results = Promise.allSettled(calls)
  await expect(rpc.call("hold", {})).rejects.toThrow("Too many pending")
  await rpc.close()
  for (const result of await results) {
    expect(result).toMatchObject({ status: "rejected", reason: { code: "runtime_lost", uncertain: true } })
  }
  await expect(rpc.call("hold", {})).rejects.toMatchObject({ code: "runtime_lost", uncertain: false })
})

it("reports a missing executable without disclosing the path", async () => {
  const error = await connect({ ...config, codexPath: join(root, "secret") }).catch(error => error)
  expect(String(error)).toContain("SSH")
  expect(String(error)).not.toContain("secret")
})

it.each(["malformed", "invalid", "exit"])("fails pending calls without leaking content on %s", async method => {
  const rpc = await open()
  const error = await rpc.call(method, {}).catch(error => error)
  expect(error).toMatchObject({ code: "runtime_lost", uncertain: true })
  expect(String(error)).not.toContain("private project secret")
})

it("handles a broken pipe and rejects subsequent writes", async () => {
  const rpc = await open()
  await rpc.call("pipe", {})
  await expect(rpc.call("echo", {})).rejects.toMatchObject({ code: "runtime_lost" })
})

it.each(["reply", "replyError"])("settles %s on write and reports a broken pipe", async method => {
  const rpc = await open()
  const respond = () => method === "reply" ? rpc.reply("question", true) : rpc.replyError("question", -32601, "Unsupported")
  async function ask() {
    const request = Promise.withResolvers<void>()
    const off = rpc.onFrame(frame => { if (frame.kind === "request") request.resolve() })
    const result = rpc.call("ask", {}).catch(error => error)
    await request.promise
    off()
    return { result }
  }
  const first = await ask()
  await expect(respond()).resolves.toBeUndefined()
  expect(await first.result).toEqual(method === "reply" ? true : { code: -32601, message: "Unsupported" })
  await ask()
  await rpc.call("pipe", {})
  await expect(respond()).rejects.toMatchObject({ code: "runtime_lost", uncertain: true })
})

it("rejects a reply dropped behind a blocked write on shutdown", async () => {
  writeFileSync(config.codexPath + ".startup", "")
  const rpc = await open()
  rpc.onFrame(() => {})
  const blocked = rpc.call("hold", "x".repeat(2_000_000)).catch(error => error)
  const result = Promise.allSettled([rpc.reply("startup", true)])
  await rpc.close()
  expect(await blocked).toMatchObject({ code: "runtime_lost" })
  expect(await result).toMatchObject([{ status: "rejected", reason: { code: "runtime_lost", uncertain: true } }])
})

it("returns 503 and one uncertainty warning when the child closes stdin before an approval", async () => {
  writeFileSync(config.codexPath + ".e2e", root)
  await app.runtime.retry()
  const rpc = app.runtime.current!
  const session = app.projects.forSession("owner")
  const projectId = (await session.register("Test", await session.preview(root, false))).id
  const { threadId } = await app.turns.submit({ opId: crypto.randomUUID(), projectId, text: "start" })
  expect(await rpc.call("fixture/approval", { threadId, scope: pwdScope })).toBe(true)
  const { generation, requestId, token } = app.requests.pending()[0]
  const password = "test password with spaces"
  db.prepare("INSERT INTO owner VALUES (1, ?)").run(await hash(password))
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { origin }, payload: { password } })
  const cookie = String(login.headers["set-cookie"]).split(";")[0]
  const answer = () => app.inject({ method: "POST", url: "/api/answers",
    headers: { origin, cookie, "x-csrf-token": login.json().csrfToken },
    payload: { key: { generation, requestId, token, projectId, threadId }, decision: { action: "command", index: 0 } } })
  await rpc.call("pipe", {})
  const response = await answer()
  expect(response.statusCode).toBe(503)
  expect(response.json()).toMatchObject({ message: "Delivery uncertain. Check the conversation." })
  expect(app.requests.pending()).toEqual([])
  expect((await answer()).statusCode).toBe(409)
  await app.runtime.close()
  expect((await app.live.snapshot()).notices).toMatchObject([{ reason: "uncertain", target: { projectId, threadId } }])
})

it("redacts remote errors and handles writes larger than the pipe buffer", async () => {
  const rpc = await open()
  const error = await rpc.call("error", {}).catch(error => error)
  expect(error).toMatchObject({ code: -32602 })
  expect(String(error)).not.toContain("private project secret")
  const value = "é".repeat(200000)
  const first = rpc.call("echo", value)
  const second = rpc.call("echo", value + "2")
  expect(await Promise.all([first, second])).toEqual([value, value + "2"])
})

it("offers SSH guidance for missing credentials and allows a local provider", async () => {
  writeFileSync(config.codexPath + ".missing", "")
  await expect(connect(config)).rejects.toThrow(/SSH.*codex login/)
  writeFileSync(config.codexPath + ".local", "")
  await open()
})

it("protects runtime status and manual retry and restarts a lost child", async () => {
  await app.close()
  writeFileSync(config.codexPath + ".missing", "")
  app = buildApp(config, db, { runtime: true })
  const url = "/api/runtime"
  expect((await app.inject(url)).statusCode).toBe(401)
  const password = "test password with spaces"
  db.prepare("INSERT INTO owner VALUES (1, ?)").run(await hash(password))
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { origin }, payload: { password } })
  const cookie = String(login.headers["set-cookie"]).split(";")[0]
  const headers = { origin, cookie }
  const retry = (csrfToken: string) => app.inject({
    method: "POST", url: url + "/retry", headers: { ...headers, "x-csrf-token": csrfToken },
  })
  expect((await retry("wrong")).statusCode).toBe(403)
  const status = async () => (await app.inject({ url, headers })).json()
  await vi.waitFor(async () => expect((await status()).message).toMatch(/SSH.*codex login/))
  rmSync(config.codexPath + ".missing")
  expect((await retry(login.json().csrfToken)).statusCode).toBe(200)
  const original = app.runtime.current!
  expect(await status()).toMatchObject({ generation: original.generation })
  await expect(original.call("exit", {})).rejects.toMatchObject({ code: "runtime_lost" })
  await vi.waitFor(() => expect(app.runtime.current).toBeTruthy())
  expect(app.runtime.current!.generation).not.toBe(original.generation)
})

it.each([["", null], [', userAgent: "codex_web_ui/0.172.0 (synthetic)"', "0.172.0"], [", userAgent: 4", null]])(
  "keeps optional CLI metadata independent of initialization (%s)", async (field, expected) => {
    const source = readFileSync(config.codexPath, "utf8")
    writeFileSync(config.codexPath, source.replace(', userAgent: "fake"', field ?? ""))
    const rpc = await open()
    expect(rpc.cliVersion).toBe(expected)
    expect(await rpc.call("initializations", {})).toBe(1)
  })

it("recognizes only explicit reviewer policy rejections and redacts the message", async () => {
  const child = await open()
  for (const [message, category] of [
    ["approvalsReviewer is disabled by managed policy.", "reviewer_restricted"],
    ["approvals_reviewer forbidden by policy", "reviewer_restricted"],
    ["private approvalsReviewer is disabled by policy", undefined],
    ["approvalPolicy is disabled by policy", undefined],
  ]) {
    await expect(child.call("error", { message })).rejects.toMatchObject({
      code: -32602, category, message: "Codex rejected the request",
    })
  }
})

it("keeps sampling and predictions unavailable on an unrecognized API-key connection", async () => {
  await app.runtime.retry()
  const rpc = app.runtime.current!
  const { hello, optionalCalls } = await rpc.call("fixture/optional", {}) as {
    hello: { params: unknown }, optionalCalls: { method: string }[]
  }
  expect(hello.params).toHaveProperty("capabilities.experimentalApi", true)
  expect(optionalCalls.filter(c => c.method.startsWith("thread/sample"))).toHaveLength(0)
  expect(optionalCalls.filter(c => c.method.startsWith("thread/prediction"))).toHaveLength(0)
  expect(rpc.sample).toBeUndefined()
  expect((await app.live.snapshot()).titlesAvailable).toBe(false)
})
