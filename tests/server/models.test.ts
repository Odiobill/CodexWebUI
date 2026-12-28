import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { Runtime, type Frame, type Rpc } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import type { Choice, Target } from "../../src/shared/api.js"

const origin = "https://example.test"
let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let target: Target
let headers: Record<string, string>
let rpc: Rpc
let notify: (method: string, params: object) => void
let native: { model: string | null; reasoningEffort: string | null }
let vanished: boolean
let calls: [string, Record<string, string>][]
const params = (method: string) => calls.filter(([m]) => method === m).map(([, p]) => p)
const previous = { model: "custom", effort: "high" }
const defaults = { model: "standard", effort: "low" }
const predict = "thread/prediction/request"
const models = (query: Record<string, string> = target) => app.inject({ url: "/api/models", query, headers })
const choose = (choice = previous) => app.inject({ method: "PUT", url: "/api/choice", headers, payload: { ...target, choice } })
const send = (choice?: Choice, threadId?: string, expectedTurnId?: string) =>
  app.inject({ method: "POST", url: "/api/turns", headers,
    payload: { opId: randomUUID(), text: "hello", projectId: target.projectId, threadId, expectedTurnId, choice } })
const complete = (status = "completed") =>
  notify("turn/completed", { threadId: target.threadId, turn: { id: "turn", status } })
const update = (text: string | null, sourceTurnId = "turn", threadId = target.threadId, type = "completed") =>
  notify("thread/prediction/updated", { sourceTurnId, threadId, result: { type, text } })

function start(verifiedPredictions = false) {
  const handlers = new Set<(frame: Frame, rpc: Rpc) => void>()
  vi.spyOn(Runtime.prototype, "onFrame").mockImplementation(fn => {
    handlers.add(fn)
    return () => handlers.delete(fn)
  })
  notify = (method, params) => handlers.forEach(handle => handle({ kind: "notification", method, params }, rpc))
  app = buildApp(readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") }), db, { verifiedPredictions })
  vi.spyOn(app.runtime, "current", "get").mockReturnValue(rpc)
  return vi.spyOn(app.live, "publish")
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-models-"))
  db = openStore(join(root, "state"))
  calls = []
  vanished = false
  native = { model: null, reasoningEffort: null }
  rpc = {
    generation: "g",
    async call(method, params) {
      const p = params as Record<string, string>
      calls.push([method, p])
      const thread = { ...native, id: p.threadId ?? "chat", cwd: root, updatedAt: 1, ephemeral: false, source: "cli",
        preview: "hello", status: { type: "idle" } }
      if (method === "thread/list") return { data: [thread] }
      if (method === "thread/unsubscribe") return { status: "unsubscribed" }
      if (method === "turn/start") return { turn: { id: "turn", status: "inProgress" } }
      if (method === "turn/steer") return { turnId: p.expectedTurnId }
      if (method === "config/read") return { config: { model: "standard", model_reasoning_effort: "low", approvals_reviewer: "auto_review", secret: "private" } }
      if (method === "model/list") {
        const model = p.cursor ? "custom" : "standard"
        const efforts = p.cursor ? ["high"] : ["medium", "low"]
        return { data: [{ id: "alias", model, displayName: model, isDefault: !!p.cursor,
          supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })),
          defaultReasoningEffort: efforts[0] }], nextCursor: p.cursor || vanished ? null : "more" }
      }
      return { thread }
    },
    reply() {}, replyError() {}, onFrame() { return () => {} }, async close() {},
  }
  start()
  const token = randomBytes(32).toString("base64url")
  const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("owner", digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  const session = app.projects.forSession("owner")
  const { id } = await session.register("Work", await session.preview(root, false))
  target = { projectId: id, threadId: "chat" }
})

afterEach(async () => {
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("pages through native models and uses project configuration then existing thread settings", async () => {
  const result = await models({ projectId: target.projectId })
  expect(result.json()).toMatchObject({ defaultReviewer: "auto_review", effective: defaults,
    models: [{ model: "standard", efforts: ["medium", "low"] }, { model: "custom", efforts: ["high"] }] })
  expect(result.payload).not.toContain("private")
  expect(params("config/read")[0]).toMatchObject({ cwd: root })
  expect(params("model/list")[1]).toMatchObject({ cursor: "more" })
  native = { model: "custom", reasoningEffort: null }
  expect((await models()).json().effective).toEqual(previous)
  native = { model: "standard", reasoningEffort: "medium" }
  expect((await models()).json().effective).toEqual({ model: "standard", effort: "medium" })
  expect((await models({ ...target, threadId: "other" })).statusCode).toBe(404)
})

it("rejects unsupported efforts before persisting, forwarding or creating a thread", async () => {
  const invalid = { ...previous, effort: "low" }
  expect((await send(invalid)).statusCode).toBe(400)
  expect((await choose(invalid)).statusCode).toBe(400)
  expect((await models()).json().effective).toEqual(defaults)
  expect(params("thread/start")).toEqual([])
  expect(params("turn/start")).toEqual([])
})

it("broadcasts to both devices, persists across restart and never overrides steer", async () => {
  expect((await choose()).statusCode).toBe(200)
  expect(app.live.publish).toHaveBeenCalledWith({ type: "choice", target, choice: previous })
  await app.close()
  start()
  expect((await models()).json().effective).toEqual(previous)
  await send(undefined, "chat")
  expect(params("turn/start")[0]).toMatchObject(previous)
  await send(defaults, "chat", "turn")
  expect(params("turn/steer")[0]).not.toHaveProperty("model")
  expect(params("turn/steer")[0]).not.toHaveProperty("effort")
  const choicesAfterSteer = async () => (await models()).json().effective
  expect(await choicesAfterSteer()).toEqual(previous)
  expect(calls.some(([method]) => method.startsWith("config/") && method !== "config/read")).toBe(false)
})

it("saves the first explicit choice and reports the supported fallback if it disappears", async () => {
  expect((await send(previous)).json().state).toBe("accepted")
  expect((await models()).json().effective).toEqual(previous)
  complete()
  vanished = true
  await send(undefined, "chat")
  expect(params("turn/start")[1]).toMatchObject(defaults)
  expect((await models()).json()).toMatchObject({ fallback: true, effective: defaults })
})

it("can send using native defaults when model listings fail", async () => {
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (method, p) => {
    if (method === "model/list") throw new Error()
    return call(method, p)
  })
  expect((await models()).statusCode).toBe(503)
  expect((await send()).json().state).toBe("accepted")
  expect(params("turn/start")[0]).not.toHaveProperty("model")
})

it("omits all prediction traffic unless verified", async () => {
  await send()
  complete()
  update("text")
  expect(params(predict)).toEqual([])
  expect(app.live.publish).not.toHaveBeenCalledWith(expect.objectContaining({ type: "prediction" }))
})

it("requests after success only and matches both thread and turn exactly once", async () => {
  await app.close()
  const publish = start(true)
  await send()
  complete()
  expect(params(predict)).toEqual([{ threadId: "chat", sourceTurnId: "turn" }])
  update("wrong", "turn", "other")
  update("wrong", "old")
  update("suggested")
  update("duplicate")
  expect(publish.mock.calls.filter(([c]) => c.type === "prediction")).toEqual([
    [{ type: "prediction", target, sourceTurnId: "turn", text: "suggested" }],
  ])
})

it.each(["changed", "failed", "interrupted", "null", "empty", "error"])("drops %s predictions", async scenario => {
  await app.close()
  const publish = start(true)
  await send()
  const cancelled = ["failed", "interrupted"].includes(scenario)
  complete(cancelled ? scenario : "completed")
  if (scenario === "changed") await send(undefined, "chat")
  if (cancelled) expect(params(predict)).toEqual([])
  update(scenario === "null" ? null : scenario === "empty" ? "  " : "late", "turn", "chat",
    scenario === "error" ? "failed" : "completed")
  expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ type: "prediction" }))
})

it.each(["model", "effort"])("reports a vanished CLI %s and applies the fallback to that turn", async field => {
  native = field === "model" ? { model: "gone", reasoningEffort: "high" }
    : { model: "standard", reasoningEffort: "gone" }
  expect((await models()).json()).toMatchObject({ fallback: true, effective: defaults })
  expect((await send(undefined, "chat")).json().state).toBe("accepted")
  expect(params("turn/start")[0]).toMatchObject(defaults)
  expect(app.live.publish).toHaveBeenCalledWith({ type: "choice", target, choice: defaults, fallback: true })
})

it("inherits a native thread without overrides when discovery fails", async () => {
  native = { model: "custom", reasoningEffort: "high" }
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (method, p) => {
    if (method === "model/list") throw new Error()
    return call(method, p)
  })
  expect((await send(undefined, "chat")).json().state).toBe("accepted")
  expect(params("turn/start")[0]).not.toHaveProperty("model")
})

it.each([
  { field: "model", config: { model: "gone", model_reasoning_effort: "low" }, expected: previous },
  { field: "effort", config: { model: "standard", model_reasoning_effort: "gone" },
    expected: { model: "standard", effort: "medium" } },
])("replaces a vanished configured $field for first and resumed turns with no thread settings", async ({ config, expected }) => {
  const call = rpc.call
  vi.spyOn(rpc, "call").mockImplementation(async (method, p) => method === "config/read" ? { config } : call(method, p))
  for (const threadId of [undefined, "chat"]) {
    const query = threadId ? target : { projectId: target.projectId }
    expect((await models(query)).json()).toMatchObject({ fallback: true, effective: expected })
    expect((await send(undefined, threadId)).json().state).toBe("accepted")
    expect(params("turn/start").at(-1)).toMatchObject(expected)
    expect(app.live.publish).toHaveBeenCalledWith({ type: "choice", target, choice: expected, fallback: true })
    complete()
  }
})
