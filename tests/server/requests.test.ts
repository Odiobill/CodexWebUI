import { createHash, randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { createApprovalIds } from "../../src/server/codex/approval-ids.js"
import { Runtime, type Rpc, type Frame } from "../../src/server/codex/transport.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import type { RequestEvent } from "../../src/shared/events.js"

import { networkScope, pwdScope } from "../fixtures/approval.js"
const origin = "https://example.test"
const child = (generation: string) => ({
  generation, reply: vi.fn(), replyError: vi.fn(), forget: vi.fn(), call: vi.fn(),
  onFrame: () => () => {}, async close() {},
})
let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let rpc: ReturnType<typeof child>
let headers: Record<string, string>
let projectId: string
let emit: (frame: Frame, source?: Rpc) => void
const threadId = "thread"
const common = { threadId, turnId: "turn", itemId: "item", startedAtMs: 1 }
const mcp = "mcpServer/elicitation/request"
const form = { threadId, serverName: "CrossReview", message: "Proceed?", mode: "form",
  requestedSchema: { type: "object", properties: { consent: { type: "boolean", default: false } }, required: ["consent"] } }
const ask = (method = mcp, params: object = form, id: number | string = 1) => emit({ kind: "request", method, params, id })
function warnings() {
  const notices: Extract<RequestEvent, { type: "unsupported" }>[] = []
  app.requests.subscribe(event => { if (event.type === "unsupported") notices.push(event) })
  return notices
}
function key(requestId: string | number = 1) {
  const request = app.requests.pending().find(p => p.requestId === requestId)!
  const { generation, threadId, projectId, token } = request
  return { generation, threadId, projectId, requestId, token }
}
const post = async (decision: object, target = key()) =>
  (await app.inject({ method: "POST", url: "/api/answers", headers, payload: { key: target, decision } })).statusCode

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "codex-requests-"))
  const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state") })
  db = openStore(config.stateDir)
  rpc = child("a")
  const observers = new Set<(frame: Frame, rpc: Rpc) => void>()
  vi.spyOn(Runtime.prototype, "onFrame").mockImplementation(fn => {
    observers.add(fn)
    return () => observers.delete(fn)
  })
  emit = (frame, source = rpc) => observers.forEach(fn => fn(frame, source))
  app = buildApp(config, db)
  vi.spyOn(app.runtime, "current", "get").mockImplementation(() => rpc)
  const token = randomBytes(32).toString("base64url")
  const digest = (value: string) => createHash("sha256").update(value).digest("base64url")
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run("owner", digest(token), Date.now() + 60000)
  headers = { origin, cookie: "__Host-session=" + token, "x-csrf-token": digest("csrf:" + token) }
  const session = app.projects.forSession("owner")
  projectId = (await session.register("Work", await session.preview(root, false))).id
  vi.spyOn(app.turns, "target").mockImplementation(id => id === threadId ? { projectId, threadId } : undefined)
  vi.spyOn(app.turns, "active").mockReturnValue("turn")
  vi.spyOn(app.turns, "approvalStart").mockReturnValue({ startId: "start", confirmedTurnId: "turn" })
})

afterEach(async () => {
  vi.useRealTimers()
  await app.close()
  vi.restoreAllMocks()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("rejects a stale phone after a request ID is reused", async () => {
  ask()
  const previous = rpc
  const old = key()
  emit({ kind: "exit" })
  rpc = child("b")
  ask()
  emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId, requestId: 1 } }, previous)
  const decision = { action: "accept", values: { consent: false } }
  const replyFromOldChild = () => post(decision, old)
  const concurrentReplies = () => Promise.all([post(decision), post(decision)])
  const repliesToNewChild = rpc.reply.mock.calls
  expect(await replyFromOldChild()).toBe(409)
  const pending = app.requests.pending()[0]
  const defaultConsent = pending.kind === "mcp" ? pending.fields.properties.consent.default : undefined
  expect((await concurrentReplies()).sort()).toEqual([200,409])
  expect(repliesToNewChild).toHaveLength(1)
  expect(defaultConsent).toBe(false)
  expect(repliesToNewChild[0]).toEqual([1, { action: "accept", content: { consent: false } }])
})

it("keeps typed MCP values and validates required fields, limits and choices", async () => {
  ask(mcp, { ...form, requestedSchema: { ...form.requestedSchema, properties: {
    ...form.requestedSchema.properties, n: { type: "integer", minimum: 1 },
    color: { type: "string", oneOf: [{ const: "r", title: "Red" }] },
    tags: { type: "array", items: { type: "string", enum: ["A", "B"] } },
  } } })
  const values = { consent: false, n: 1, color: "r", tags: ["A"] }
  for (const invalid of [{}, ...[{ n: 0 }, { n: 1.1 }, { consent: "false" }, { color: "Red" }, { tags: ["C"] }, { extra: 1 }].map(p => ({ ...values, ...p }))]) {
    expect(await post({ action: "accept", values: invalid })).toBe(400)
  }
  expect(await post({ action: "accept", values })).toBe(200)
  expect(rpc.reply).toHaveBeenCalledWith(1, { action: "accept", content: values })
})

it.each(["decline", "cancel"])("preserves MCP %s", async action => {
  ask()
  expect(await post({ action })).toBe(200)
  expect(rpc.reply).toHaveBeenCalledWith(1, { action })
})

it("binds approvals to their proposed scope and keeps RPC ID types distinct", async () => {
  ask("item/commandExecution/requestApproval", { ...common, ...networkScope })
  ask("item/fileChange/requestApproval", { ...common, grantRoot: root }, "1")
  expect(await post({ action: "command", index: 0 }, key("1"))).toBe(400)
  expect(await post({ action: "command", index: 0 })).toBe(400)
  expect(await post({ action: "command", index: 0, confirmed: true })).toBe(200)
  expect(rpc.reply.mock.calls[0][0]).toBe(1)
  expect(rpc.reply.mock.calls[0][1]).toEqual({ decision: {
    applyNetworkPolicyAmendment: { network_policy_amendment: { host: "packages.example.test", action: "deny" } },
  } })
  expect(await post({ action: "acceptForSession" }, key("1"))).toBe(200)
  expect(rpc.reply.mock.calls[1]).toEqual(["1", { decision: "acceptForSession" }])
})

it("keeps the offer pending after forged answers", async () => {
  ask("item/commandExecution/requestApproval", { ...common, ...pwdScope })
  const k = key()
  const pick = { action: "command", index: 0 }
  for (const bad of [
    { action: "accept" }, { action: "network", index: 0 }, { action: "execpolicy" },
    { ...pick, scope: { command: "edited" } }, { ...pick, values: {} },
    { ...pick, index: 1 }, { ...pick, confirmed: true }, { ...pick, confirmed: false },
    { ...pick, index: 1, confirmed: false }, { ...pick, index: -1 }, { ...pick, index: 0.1 }, { ...pick, index: 3 },
  ]) {
    expect(await post(bad, k)).toBe(400)
    expect(rpc.reply).not.toHaveBeenCalled()
  }
  expect(await post(pick, k)).toBe(200)
  expect(rpc.reply.mock.calls).toEqual([[1, { decision: "accept" }]])
})

it("does not publish command choices for an unavailable project", () => {
  vi.spyOn(app.projects, "list").mockReturnValue([{ id: projectId, name: "Work", path: root, available: false }])
  ask("item/commandExecution/requestApproval", { ...common, ...pwdScope })
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
})

it("rejects an unknown permission root before offering a grant", () => {
  ask("item/permissions/requestApproval", {
    ...common, cwd: root,
    permissions: { fileSystem: { entries: [
      { access: "write", path: { type: "special", value: { kind: "unknown", path: "future" } } },
    ] } },
  })
  expect(app.requests.pending()).toHaveLength(0)
  expect(rpc.replyError).toHaveBeenCalledOnce()
})

it("grants only requested permissions or denies with an empty profile", async () => {
  const permissions = { network: { enabled: true }, fileSystem: { write: [root] } }
  for (const action of ["turn", "session", "decline"]) {
    ask("item/permissions/requestApproval", { ...common, permissions, cwd: root }, action)
    expect(await post({ action, permissions: {} }, key(action))).toBe(400)
    expect(await post({ action }, key(action))).toBe(200)
    expect(rpc.reply).toHaveBeenCalledWith(action, action === "decline" ? { permissions: {}, scope: "turn" } : { permissions, scope: action })
  }
})

it("preserves typed answers and enforces closed questions", async () => {
  const q = { header: "Plan", question: "Which?" }
  ask("item/tool/requestUserInput", { threadId, turnId: "turn", itemId: "item", isBlocking: true, questions: [
    { ...q, id: "q", options: [{ label: "yes", description: "Go" }] }, { ...q, id: "text", isSecret: true },
  ] })
  expect(await post({ action: "submit", values: { q: "no", text: "more" } })).toBe(400)
  expect(await post({ action: "submit", values: { q: "yes", text: "more" } })).toBe(200)
  expect(rpc.reply).toHaveBeenCalledWith(1, { answers: { q: { answers: ["yes"] }, text: { answers: ["more"] } } })
})

it("disconnects without answering and prevents project removal until expiry", async () => {
  const unsubscribe = app.requests.subscribe(vi.fn())
  ask()
  const original = key()
  unsubscribe()
  expect(rpc.reply).not.toHaveBeenCalled()
  const remove = () => app.inject({ method: "DELETE", url: "/api/projects/" + projectId, headers })
  expect((await remove()).statusCode).toBe(409)
  emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId, requestId: 1 } })
  expect(await post({ action: "cancel" }, original)).toBe(409)
  expect(rpc.forget).toHaveBeenCalledWith(1)
  expect((await remove()).statusCode).toBe(204)
})

it("rejects invalid scope and expires only the matching turn", async () => {
  ask(mcp, { ...form, turnId: "other" }, 2)
  expect(rpc.replyError).toHaveBeenCalled()
  ask()
  expect(await post({ action: "decline" }, { ...key(), projectId: "other" })).toBe(409)
  const complete = (id: string) => emit({ kind: "notification", method: "turn/completed", params: { threadId, turn: { id } } })
  complete("other")
  expect(app.requests.pending()).toHaveLength(1)
  complete("turn")
  expect(app.requests.pending()).toHaveLength(0)
})

it("explains unsupported requests and explicitly cancels unsupported forms", () => {
  const events = warnings()
  ask(mcp, { threadId, serverName: "CrossReview", message: "Proceed?", mode: "url",
    url: "https://example.test/confirm", elicitationId: "confirm" })
  expect(rpc.reply).toHaveBeenCalledWith(1, { action: "cancel" })
  expect(events).toMatchObject([{ notice: { reason: "unsupportedRequest", target: { projectId, threadId } } }])
  ask("future", common, 2)
  expect(rpc.replyError.mock.calls).toEqual([[2, -32601, expect.any(String)]])
  expect(events[1].notice.reason).toBe("unsupportedRequest")
  expect(app.requests.pending()).toEqual([])
})

it("never retries a failed write", async () => {
  const events = warnings()
  ask()
  const original = key()
  rpc.reply.mockImplementation(() => { throw new Error("private") })
  expect(await post({ action: "cancel" })).toBe(503)
  expect(await post({ action: "cancel" }, original)).toBe(409)
  expect(rpc.reply).toHaveBeenCalledTimes(1)
  expect(events).toMatchObject([{ notice: { reason: "uncertain", target: { projectId, threadId }, turnId: "turn" } }])
})

it("keeps an unverified early MCP turn out of a delivery warning", async () => {
  vi.mocked(app.turns.active).mockReturnValue(undefined)
  vi.mocked(app.turns.approvalStart).mockReturnValue({ startId: "start" })
  const events = warnings()
  ask(mcp, { ...form, turnId: "private-sentinel" })
  rpc.reply.mockImplementation(() => { throw new Error("private-sentinel") })
  expect(await post({ action: "cancel" })).toBe(503)
  expect(events).toMatchObject([{ notice: { reason: "uncertain", target: { projectId, threadId }, turnId: null } }])
  expect(JSON.stringify(events)).not.toContain("private-sentinel")
})

function realTurns() {
  vi.mocked(app.turns.target).mockRestore()
  vi.mocked(app.turns.active).mockRestore()
  vi.mocked(app.turns.approvalStart).mockRestore()
}

const command = "item/commandExecution/requestApproval"
const turn = (id = "turn", status = "inProgress") => ({ id, status, items: [] })
const started = (id = "turn") => emit({ kind: "notification", method: "turn/started", params: { threadId, turn: turn(id) } })
const completed = (id = "turn") => emit({ kind: "notification", method: "turn/completed", params: { threadId, turn: turn(id, "completed") } })

async function deferredStart(beforeDispatch?: () => void) {
  realTurns()
  const dispatched = Promise.withResolvers<void>()
  const response = Promise.withResolvers<{ turn: ReturnType<typeof turn> }>()
  rpc.call.mockImplementation(async method => {
    if (method === "thread/start") return { thread: { id: threadId, cwd: root } }
    if (method === "config/read") beforeDispatch?.()
    if (method === "turn/start") {
      dispatched.resolve()
      return response.promise
    }
    return {}
  })
  const receipt = app.turns.submit({ opId: crypto.randomUUID(), projectId, text: "start" })
  await dispatched.promise
  return { receipt, response }
}

it.each(["notification", "response"])("holds approvals only during the matching start (%s)", async confirmation => {
  const approvals = (prefix: string) => {
    ask(command, { ...common, ...pwdScope }, prefix + "command")
    ask("item/fileChange/requestApproval", common, prefix + "file")
    ask("item/permissions/requestApproval", { ...common, cwd: root, permissions: {} }, prefix + "permissions")
  }
  const { receipt, response } = await deferredStart(() => approvals("before"))
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls).toEqual(["command", "file", "permissions"].map(kind => ["before" + kind, -32602, expect.any(String)]))
  vi.useFakeTimers()
  approvals("early")
  expect(app.requests.busy(projectId)).toBe(true)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.reply).not.toHaveBeenCalled()
  if (confirmation === "notification") {
    started()
    expect(app.turns.active(threadId)).toBeUndefined()
  } else {
    response.resolve({ turn: turn() })
    await receipt
  }
  expect(app.requests.pending().map(p => p.kind)).toEqual(["command", "file", "permissions"])
  approvals("after")
  await vi.advanceTimersByTimeAsync(15_000)
  vi.useRealTimers()
  expect(app.requests.pending()).toHaveLength(6)
  expect(rpc.replyError).toHaveBeenCalledTimes(3)
  expect(await post({ action: "command", index: 0 }, key("earlycommand"))).toBe(200)
  if (confirmation === "notification") response.resolve({ turn: turn() })
  await receipt
  expect(app.requests.pending()).toHaveLength(5)
  expect(rpc.reply).toHaveBeenCalledOnce()
})

it.each(["resolved", "completed", "terminal response", "mismatch", "rejected", "exit", "timeout"])(
  "never resurrects a held approval (%s)", async end => {
    const { receipt, response } = await deferredStart()
    const events = warnings()
    vi.useFakeTimers()
    ask(command, { ...common, ...pwdScope })
    expect(app.requests.pending()).toEqual([])
    if (end === "resolved") emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId, requestId: 1 } })
    if (end === "completed") {
      completed()
      started()
    }
    if (end === "exit") emit({ kind: "exit" })
    if (end === "timeout") await vi.advanceTimersByTimeAsync(15_000)
    if (end === "rejected") response.reject(Object.assign(new Error(), { code: -32602 }))
    else response.resolve({ turn: turn(end === "mismatch" ? "other" : "turn", end === "terminal response" ? "completed" : "inProgress") })
    await receipt
    expect(app.requests.pending()).toEqual([])
    expect(app.requests.busy(projectId)).toBe(false)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(rpc.reply).not.toHaveBeenCalled()
    if (["mismatch", "timeout", "rejected"].includes(end)) {
      expect(rpc.replyError.mock.calls).toEqual([[1, -32602, expect.any(String)]])
      expect(events).toMatchObject([{ notice: { reason: "invalidContext", turnId: null } }])
    } else expect(rpc.replyError).not.toHaveBeenCalled()
  })

it.each(["response", "notification", "completion"])("retires confirmed approvals after conflicting or terminal %s", async source => {
  const { receipt, response } = await deferredStart()
  ask(command, { ...common, ...pwdScope })
  started()
  const original = key()
  if (source === "notification") started("other")
  if (source === "completion") completed()
  response.resolve({ turn: turn(source === "response" ? "other" : "turn") })
  await receipt
  started()
  ask(command, { ...common, ...pwdScope, turnId: app.turns.active(threadId) ?? "turn" }, 2)
  expect(app.requests.pending()).toEqual([])
  expect(await post({ action: "command", index: 0 }, original)).toBe(409)
  expect(rpc.reply).not.toHaveBeenCalled()
})

it.each([true, false])("retains a matching completion across a delayed prior completion (started=%s)", async notified => {
  const { receipt, response } = await deferredStart()
  const accepted = vi.spyOn(app.live, "accepted")
  ask(command, { ...common, ...pwdScope })
  if (notified) started()
  completed()
  completed("prior")
  response.resolve({ turn: turn() })
  expect(await receipt).toMatchObject({ state: "accepted" })
  expect(app.requests.pending()).toEqual([])
  expect(app.turns.active(threadId)).toBeUndefined()
  expect(app.turns.busy(projectId)).toBe(false)
  expect(accepted).not.toHaveBeenCalled()
})

it("keeps unrelated completions from expiring a held approval", async () => {
  const { receipt, response } = await deferredStart()
  ask(command, { ...common, ...pwdScope })
  completed("prior")
  completed("older")
  response.resolve({ turn: turn() })
  await receipt
  expect(app.requests.pending()).toHaveLength(1)
  expect(rpc.replyError).not.toHaveBeenCalled()
})

it("does not publish a held approval after its project becomes unavailable", async () => {
  const { receipt, response } = await deferredStart()
  ask(command, { ...common, ...pwdScope })
  vi.spyOn(app.projects, "list").mockReturnValue([{ id: projectId, name: "Work", path: root, available: false }])
  response.resolve({ turn: turn() })
  await receipt
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls).toEqual([[1, -32602, expect.any(String)]])
})

it("does not promote from a notification conflicting with a statusless response", async () => {
  const { receipt, response } = await deferredStart()
  ask(command, { ...common, ...pwdScope })
  response.resolve({ turn: turn("other", "") })
  await receipt
  started()
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls).toEqual([[1, -32602, expect.any(String)]])
})

it("warns about a mismatched approval after confirmation", () => {
  const events = warnings()
  ask(command, { ...common, ...pwdScope, turnId: "other" })
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls).toEqual([[1, -32602, expect.any(String)]])
  expect(events).toMatchObject([{ notice: { reason: "invalidContext", target: { projectId, threadId }, turnId: null } }])
})

it.each(["request", "session", "start", "turn"])("expires while membership is being checked (%s)", async expired => {
  ask(command, { ...common, ...pwdScope })
  const checking = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const verify = app.projects.requireProject
  vi.spyOn(app.projects, "requireProject").mockImplementationOnce(async id => {
    checking.resolve()
    await resume.promise
    return verify(id)
  })
  const status = post({ action: "command", index: 0 })
  await Promise.race([checking.promise, status])
  if (expired === "request") emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId, requestId: 1 } })
  if (expired === "session") db.exec("DELETE FROM sessions")
  if (expired === "start") vi.mocked(app.turns.approvalStart).mockReturnValue({ startId: "replacement", confirmedTurnId: "turn" })
  if (expired === "turn") vi.mocked(app.turns.approvalStart).mockReturnValue({ startId: "start", confirmedTurnId: "replacement" })
  resume.resolve()
  expect(await status).toBe(expired === "session" ? 401 : 409)
  expect(rpc.reply).not.toHaveBeenCalled()
})

it.each(["rejected", "completed"])("expires early prompts when turn/start is %s without a notification", async status => {
  realTurns()
  rpc.call.mockImplementation(async method => {
    if (method === "thread/start") return { thread: { id: threadId, cwd: root } }
    if (method === "turn/start") {
      ask()
      if (status === "rejected") throw Object.assign(new Error(), { code: -32602 })
      return { turn: { id: "turn", status } }
    }
    return {}
  })
  const observed = vi.fn()
  app.requests.subscribe(observed)
  await app.turns.submit({ opId: crypto.randomUUID(), projectId, text: "start" })
  expect(observed).toHaveBeenCalledWith(expect.objectContaining({ type: "pending" }))
  expect(app.requests.pending()).toEqual([])
  expect(rpc.forget).toHaveBeenCalledWith(1)
})

it("ignores stale completions and resolutions from another thread or child", async () => {
  const previous = rpc
  rpc = child("new")
  ask()
  emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId: "other", requestId: 1 } })
  emit({ kind: "notification", method: "turn/completed", params: { threadId, turn: { id: "turn" } } }, previous)
  emit({ kind: "exit" }, previous)
  expect(rpc.forget).not.toHaveBeenCalled()
  expect(await post({ action: "cancel" })).toBe(200)
  ask(mcp, form, 2)
  emit({ kind: "exit" })
  expect(app.requests.pending()).toEqual([])
})

it("accepts only validated fields on simple OpenAI MCP forms", async () => {
  ask(mcp, { ...form, mode: "openai/form", requestedSchema: {
    type: "object", properties: { code: { type: "string", minLength: 2, maxLength: 3 },
      answer: { type: "string", enum: ["A", "B"], enumNames: ["First", "Second"], default: "A" } },
  } })
  expect(await post({ action: "accept", values: { code: "x" } })).toBe(400)
  expect(await post({ action: "accept", values: { answer: "First" } })).toBe(400)
  expect(await post({ action: "accept", values: { answer: "A", code: "123" } })).toBe(200)
})

it.each([
  [{}, "missingChoices"],
  [{ availableDecisions: null }, "missingChoices"],
  [{ availableDecisions: [] }, "missingChoices"],
  [{ availableDecisions: "accept" }, "invalidChoices"],
  [{ availableDecisions: ["accept", "private-sentinel"] }, "invalidChoices"],
  [{ additionalPermissions: { unknown: true } }, "unsupportedScope"],
  [{ kind: "writeStdin" }, "terminalInput"],
  [{ kind: "humanCommand" }, "humanCheckpoint"],
] as const)("rejects an incompatible command once with fixed warning %j → %s", (fields, reason) => {
  const events = warnings()
  const log = vi.spyOn(console, "error")
  ask(command, { ...common, command: "private-sentinel", reason: "private-sentinel", cwd: "/private-sentinel",
    approvalId: "private-sentinel", ...fields }, "private-sentinel")
  expect(rpc.replyError.mock.calls).toEqual([["private-sentinel", -32601, expect.any(String)]])
  expect(rpc.reply).not.toHaveBeenCalled()
  expect(app.requests.pending()).toEqual([])
  expect(events).toMatchObject([{ notice: { reason, target: { projectId, threadId }, turnId: "turn", dismissed: false, count: 1 } }])
  expect(JSON.stringify([events, log.mock.calls, rpc.replyError.mock.calls[0][2]])).not.toContain("private-sentinel")
})

it.each([
  ["execCommandApproval", { conversationId: threadId }],
  ["applyPatchApproval", { conversationId: threadId, threadId }],
  [command, { ...common, threadId: "private-sentinel" }],
  ["item/fileChange/requestApproval", { turnId: "turn" }],
  ["item/permissions/requestApproval", {}],
] as const)("warns at service level for unassignable %s", (method, params) => {
  const events = warnings()
  ask(method, { ...params, reason: "private-sentinel" })
  expect(app.requests.pending()).toEqual([])
  expect(rpc.reply).not.toHaveBeenCalled()
  expect(rpc.replyError.mock.calls).toEqual([[1, -32602, expect.any(String)]])
  expect(events).toMatchObject([{ notice: { target: null, turnId: null, reason: "unassigned" } }])
  expect(JSON.stringify(events)).not.toContain("private-sentinel")
})

it("releases a failed rejection write and reports uncertainty without retry or diagnostics", () => {
  const log = vi.spyOn(console, "error")
  const events = warnings()
  rpc.replyError.mockImplementation(() => { throw new Error("private-sentinel") })
  ask(command, { ...common, command: "pwd" })
  expect(rpc.replyError).toHaveBeenCalledOnce()
  expect(rpc.forget.mock.calls).toEqual([[1]])
  expect(app.requests.pending()).toEqual([])
  expect(events).toMatchObject([{ notice: { target: { projectId, threadId }, turnId: "turn", reason: "uncertain" } }])
  expect(JSON.stringify([events, log.mock.calls])).not.toContain("private-sentinel")
})

const approve = { action: "command", index: 0 }
const pwd = { ...common, ...pwdScope }
const input = "item/tool/requestUserInput"
const question = { threadId, turnId: "turn", itemId: "item", isBlocking: true,
  questions: [{ id: "q", header: "Plan", question: "Which?" }] }
const resolveRequest = (thread = threadId, requestId: string | number = 1, source = rpc) =>
  emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId: thread, requestId } }, source)

it.each([
  [command, mcp, pwd, approve, form],
  [mcp, command, form, { action: "cancel" }, pwd],
  [command, input, pwd, approve, question],
  [input, command, question, { action: "submit", values: { q: "yes" } }, pwd],
] as const)("quarantines unresolved %s reused by %s", async (first, second, params, answer, next) => {
  const events = warnings()
  ask(first, params)
  expect(await post(answer)).toBe(200)
  ask(second, next)
  expect(app.requests.pending()).toEqual([])
  resolveRequest()
  ask(first, params)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.forget).not.toHaveBeenCalled()
  expect(rpc.replyError.mock.calls.map(([, code]) => code)).toEqual([-32602, -32602])
  expect(events.map(e => e.notice.reason)).toEqual(["ambiguousId", "ambiguousId"])
})

it("removes controls immediately and reports a late write failure without forgetting a replacement", async () => {
  const events = warnings()
  ask(command, pwd)
  const old = key()
  const removed = Promise.withResolvers<void>()
  app.requests.subscribe(event => { if (event.type === "resolved") removed.resolve() })
  const write = Promise.withResolvers<void>()
  rpc.reply.mockReturnValueOnce(write.promise)
  const result = post(approve, old)
  await removed.promise
  expect(app.requests.pending()).toEqual([])
  expect(await post(approve, old)).toBe(409)
  resolveRequest()
  ask(command, pwd)
  write.reject(new Error("private-sentinel"))
  expect(await result).toBe(503)
  expect(events).toMatchObject([{ notice: { reason: "uncertain", target: { projectId, threadId } } }])
  expect(JSON.stringify(events)).not.toContain("private-sentinel")
  expect(rpc.forget).not.toHaveBeenCalled()
  expect(await post(approve)).toBe(200)
  expect(rpc.reply).toHaveBeenCalledTimes(2)
})

it.each(["rejection", "MCP cancellation"])("warns only after writing a %s", async kind => {
  const events = warnings()
  const write = Promise.withResolvers<void>()
  if (kind === "rejection") {
    rpc.replyError.mockReturnValueOnce(write.promise)
    ask(command, common)
  } else {
    rpc.reply.mockReturnValueOnce(write.promise)
    ask(mcp, { ...form, mode: "url" })
  }
  expect(events).toEqual([])
  resolveRequest()
  ask(command, pwd)
  write.reject(new Error("private-sentinel"))
  await vi.waitFor(() => expect(events).toMatchObject([{ notice: { reason: "uncertain" } }]))
  expect(JSON.stringify(events)).not.toContain("private-sentinel")
  expect(rpc.forget).not.toHaveBeenCalled()
  expect(await post(approve)).toBe(200)
})

it("publishes the rejection reason on successful asynchronous delivery", async () => {
  const events = warnings()
  const write = Promise.withResolvers<void>()
  rpc.replyError.mockReturnValueOnce(write.promise)
  ask(command, { ...common, command: "pwd" })
  expect(events).toEqual([])
  write.resolve()
  await vi.waitFor(() => expect(events).toMatchObject([{ notice: { reason: "missingChoices" } }]))
})

it("quarantines premature reuse without expiring a string sibling", async () => {
  ask(command, { ...pwd, approvalId: "first" })
  ask(command, { ...pwd, approvalId: "second" }, "1")
  expect(await post(approve)).toBe(200)
  ask(command, { ...pwd, approvalId: "third" })
  resolveRequest()
  ask(command, { ...pwd, approvalId: "fourth" })
  expect(rpc.replyError.mock.calls.map(([id, code]) => [id, code])).toEqual([[1, -32602], [1, -32602]])
  expect(app.requests.pending().map(p => p.requestId)).toEqual(["1"])
  expect(await post({ action: "command", index: 0 }, key("1"))).toBe(200)
})

it("accepts a fresh token after resolution of a consumed approval", async () => {
  ask(command, pwd)
  const original = key()
  expect(await post(approve)).toBe(200)
  resolveRequest()
  ask(command, pwd)
  expect(key().token).not.toBe(original.token)
  expect(await post(approve, original)).toBe(409)
  expect(await post(approve)).toBe(200)
})

it("retains a retired turn's identity without native resolution", () => {
  ask(command, pwd)
  completed()
  expect(app.requests.pending()).toEqual([])
  ask(command, pwd)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
})

it("retains a failed write's identity", async () => {
  const events = warnings()
  ask(command, pwd)
  rpc.reply.mockImplementationOnce(() => { throw new Error("private") })
  expect(await post(approve)).toBe(503)
  ask(command, pwd)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
  expect(events.map(e => e.notice.reason)).toEqual(["uncertain", "ambiguousId"])
})

it.each([
  [command, { ...pwd, availableDecisions: [] }, -32601],
  [command, { ...pwd, turnId: "other" }, -32602],
  [command, { ...pwd, turnId: 42 }, -32602],
  ["item/fileChange/requestApproval", { ...common, turnId: null }, -32602],
  ["item/permissions/requestApproval", { ...common, turnId: "other" }, -32602],
] as const)("reserves locally rejected %s with invalid scope or context", (method, params, code) => {
  ask(method, params)
  ask(command, pwd)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls.map(([, error]) => error)).toEqual([code, -32602])
})

it("retains a rejected identity while a project's availability changes", () => {
  vi.spyOn(app.projects, "list").mockReturnValueOnce([])
  ask(command, pwd)
  ask(command, pwd)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls.map(([, code]) => code)).toEqual([-32602, -32602])
})

it("isolates reuse and delayed resolution across threads", async () => {
  vi.mocked(app.turns.target).mockImplementation(threadId => ({ projectId, threadId }))
  ask(command, pwd)
  expect(await post(approve)).toBe(200)
  ask(command, { ...pwd, threadId: "other" })
  resolveRequest()
  expect(key().threadId).toBe("other")
  expect(await post(approve)).toBe(200)
  ask(command, { ...pwd, threadId: "other" })
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
})

it("clears quarantine on child replacement and ignores obsolete resolutions", async () => {
  ask(command, pwd)
  expect(await post(approve)).toBe(200)
  ask(command, pwd)
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
  const previous = rpc
  emit({ kind: "exit" })
  rpc = child("b")
  ask(command, pwd)
  resolveRequest(threadId, 1, previous)
  expect(await post(approve)).toBe(200)
  ask(command, pwd)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
})

it("rejects reuse after a held approval expires without resolution", async () => {
  const { receipt, response } = await deferredStart()
  ask(command, pwd)
  // Retire the held request before the start is confirmed.
  app.requests.release(rpc, threadId, "turn")
  response.resolve({ turn: turn() })
  await receipt
  ask(command, pwd)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledWith(1, -32602, expect.any(String))
})

it("never evicts unresolved identities to admit another", () => {
  const ids = createApprovalIds(1)
  expect(ids.claim("a", 1)).toBe("ok")
  expect(ids.claim("a", 2)).toBe("trackingFull")
  expect(ids.claim("a", 1)).toBe("ambiguousId")
  ids.resolve("a", 1)
  expect(ids.claim("a", 1)).toBe("ambiguousId")
  expect(ids.claim("a", 2)).toBe("trackingFull")
})

it("keeps existing controls and unrelated requests usable after tracking overflow", async () => {
  ask(command, pwd)
  for (let id = 2; id <= 1024; id++) ask(command, { ...pwd, turnId: "other" }, id)
  const events = warnings()
  ask(command, pwd, 1025)
  expect(events).toMatchObject([{ notice: { reason: "trackingFull", target: { projectId, threadId }, turnId: "turn" } }])
  expect(rpc.replyError).toHaveBeenLastCalledWith(1025, -32602, expect.any(String))
  expect(await post(approve)).toBe(200)
  resolveRequest()
  ask(command, pwd, 1025)
  expect(app.requests.pending()).toEqual([])
  ask(mcp, form, 1026)
  expect(await post({ action: "cancel" }, key(1026))).toBe(200)
  ask(input, question, 1027)
  expect(await post({ action: "cancel" }, key(1027))).toBe(200)
  ask(input, question, 2)
  ask(mcp, form, 3)
  expect(app.requests.pending()).toEqual([])
  expect(events.slice(-2).map(e => e.notice.reason)).toEqual(["ambiguousId", "ambiguousId"])
})

it("rejects a delayed approval when a command ID is reused within one generation", async () => {
  const method = "item/commandExecution/requestApproval"
  ask(method, { ...common, availableDecisions: ["accept"], command: "first" })
  const original = key()
  emit({ kind: "notification", method: "serverRequest/resolved", params: { threadId, requestId: 1 } })
  ask(method, { ...common, availableDecisions: ["accept"], itemId: "another", command: "second" })
  const replacement = key()
  expect(await post({ action: "command", index: 0 }, original)).toBe(409)
  expect(rpc.reply).not.toHaveBeenCalled()
  expect(await post({ action: "command", index: 0 }, replacement)).toBe(200)
  expect(rpc.reply.mock.calls).toEqual([[1, { decision: "accept" }]])
})

it.each([0, 1, 2])("returns only native pwd choice %i once", async index => {
  ask("item/commandExecution/requestApproval", { ...common, ...pwdScope })
  expect(rpc.replyError).not.toHaveBeenCalled()
  expect(app.requests.pending()).toHaveLength(1)
  const k = key()
  const pick = { action: "command", index, ...(index === 1 && { confirmed: true }) }
  expect(await post(pick, k)).toBe(200)
  expect(await post(pick, k)).toBe(409)
  expect(rpc.reply.mock.calls).toEqual([[1, { decision: pwdScope.availableDecisions[index] }]])
})

it("does not grant a delegated command from an untracked child even after child notifications", async () => {
  vi.useFakeTimers()
  const events = warnings()
  emit({ kind: "notification", method: "thread/started", params: {
    thread: { id: "worker", parentThreadId: threadId, cwd: root },
  } })
  emit({ kind: "notification", method: "turn/started", params: { threadId: "worker", turn: { id: "child-turn" } } })
  ask(command, { ...common, ...pwdScope, threadId: "worker", turnId: "child-turn" })
  await vi.advanceTimersByTimeAsync(3000)
  expect(app.requests.pending()).toEqual([])
  expect(rpc.reply).not.toHaveBeenCalled()
  expect(rpc.replyError.mock.calls).toEqual([[1, -32602, expect.any(String)]])
  expect(events).toMatchObject([{ notice: { target: null, reason: "unassigned" } }])
  ask(command, { ...common, ...pwdScope }, 2)
  expect(app.requests.pending()).toMatchObject([{ threadId, requestId: 2, kind: "command" }])
})

function workers(...children: string[]) {
  app.agents.root(rpc, { projectId, threadId }, "turn")
  rpc.call.mockImplementation(async (_method, { threadId: id }) => ({ thread: {
    id, sessionId: "session", cwd: root, parentThreadId: id === threadId ? null : threadId,
    source: id === threadId ? "appServer" : { subAgent: { thread_spawn: { parent_thread_id: threadId, depth: 1 } } },
  } }))
  for (const id of children) {
    emit({ kind: "notification", method: "item/started", params: {
      threadId, turnId: "turn", item: { type: "subAgentActivity", kind: "started", agentThreadId: id },
    } })
    emit({ kind: "notification", method: "turn/started", params: { threadId: id, turn: turn("worker-turn") } })
  }
}
const delegated = (id: string) => ({ threadId: id, turnId: "worker-turn" })
const settle = () => new Promise(resolve => setImmediate(resolve))

it("resolves a held child callback before verification and never resurrects it", async () => {
  workers("first")
  ask(command, { ...pwd, ...delegated("first") })
  expect(rpc.replyError).not.toHaveBeenCalled()
  resolveRequest("first")
  await settle()
  expect(app.requests.pending()).toHaveLength(0)
  expect(rpc.reply.mock.calls).toHaveLength(0)
  expect(rpc.forget.mock.calls).toEqual([[1]])
})

it("admits verified siblings under the parent and expires only the matching worker", async () => {
  workers("first", "second")
  ask(command, { ...pwd, ...delegated("first") }, 7)
  ask(command, { ...pwd, ...delegated("second") }, "7")
  await settle()
  expect(app.requests.pending()).toMatchObject([7, "7"].map(requestId => ({
    threadId, projectId, requestId, turnId: "turn", source: { agentToken: expect.any(String), label: expect.any(String) },
  })))
  expect(JSON.stringify(app.requests.pending())).not.toContain("worker-turn")
  completed()
  resolveRequest("first", "7")
  expect(app.requests.pending()).toHaveLength(2)
  resolveRequest("second", "7")
  expect(app.requests.pending().map(p => p.requestId)).toEqual([7])
  emit({ kind: "notification", method: "turn/completed", params: { threadId: "first", turn: turn("worker-turn") } })
  expect(app.requests.pending()).toEqual([])
})

const answerWorker = async (target: ReturnType<typeof key>, decision: object, agentToken?: string) =>
  (await app.inject({ method: "POST", url: "/api/answers", headers, payload: { key: target, decision, agentToken } })).statusCode

it("binds reverse sibling answers to the displayed agent and consumes once across devices", async () => {
  workers("first", "second")
  ask(command, { ...pwd, ...delegated("first") }, 7)
  ask(command, { ...pwd, ...delegated("second") }, "7")
  await settle()
  const a = key(7), b = key("7")
  const [first, second] = app.requests.pending().map(p => p.source!.agentToken)
  expect(first).not.toBe(second)
  expect(await answerWorker(a, approve)).toBe(409)
  expect(await answerWorker(a, approve, second)).toBe(409)
  expect(await answerWorker({ ...a, threadId: "other" }, approve, first)).toBe(409)
  expect(rpc.reply).not.toHaveBeenCalled()
  vi.mocked(app.turns.target).mockReturnValue(undefined)
  vi.mocked(app.turns.active).mockReturnValue("new-turn")
  const cancel = () => answerWorker(b, { action: "command", index: 2 }, second)
  expect((await Promise.all([cancel(), cancel()])).sort()).toEqual([200, 409])
  expect(await cancel()).toBe(409)
  expect(await answerWorker(a, { action: "command", index: 1, confirmed: true }, first)).toBe(200)
  expect(rpc.reply.mock.calls).toEqual([["7", { decision: "cancel" }], [7, { decision: pwdScope.availableDecisions[1] }]])
})

it("applies native response validation to every delegated form", async () => {
  workers("first")
  const worker = delegated("first")
  const permissions = { network: { enabled: true } }
  ask("item/fileChange/requestApproval", { ...common, ...worker }, 1)
  ask("item/permissions/requestApproval", { ...common, ...worker, permissions, cwd: root }, 2)
  ask(mcp, { ...form, ...worker, turnId: null }, 3)
  ask(input, { ...question, ...worker }, 4)
  await settle()
  expect(app.requests.pending()).toHaveLength(4)
  const token = app.requests.pending()[0].source!.agentToken
  expect(await answerWorker(key(1), { action: "acceptForSession" }, token)).toBe(200)
  expect(await answerWorker(key(2), { action: "turn" }, token)).toBe(200)
  expect(await answerWorker(key(3), { action: "accept", values: {} }, token)).toBe(400)
  expect(await answerWorker(key(3), { action: "accept", values: { consent: true } }, token)).toBe(200)
  expect(await answerWorker(key(4), { action: "submit", values: { q: "yes" } }, token)).toBe(200)
  expect(rpc.reply.mock.calls).toEqual([[1, { decision: "acceptForSession" }], [2, { permissions, scope: "turn" }],
    [3, { action: "accept", content: { consent: true } }], [4, { answers: { q: { answers: ["yes"] } } }]])
})

it.each(["session", "resolved", "registration", "completion", "exit"])("rechecks %s during delegated dispatch", async reason => {
  workers("first")
  ask(command, { ...pwd, ...delegated("first") })
  await settle()
  const read = Promise.withResolvers<unknown>()
  const started = Promise.withResolvers<void>()
  const metadata = rpc.call.getMockImplementation()!
  rpc.call.mockImplementationOnce(() => { started.resolve(); return read.promise })
  const status = answerWorker(key(), approve, app.requests.pending()[0].source!.agentToken)
  await Promise.race([started.promise, status])
  if (reason === "session") db.exec("DELETE FROM sessions")
  if (reason === "registration") vi.spyOn(app.projects, "requireRegistration").mockRejectedValue(new Error())
  if (reason === "resolved") resolveRequest("first")
  if (reason === "exit") emit({ kind: "exit" })
  if (reason === "completion") emit({ kind: "notification", method: "turn/completed",
    params: { threadId: "first", turn: turn("worker-turn") } })
  read.resolve(metadata("thread/read", { threadId }))
  expect(await status).toBe(reason === "session" ? 401 : 409)
  expect(rpc.reply).not.toHaveBeenCalled()
  if (reason !== "session") expect(app.requests.pending()).toHaveLength(0)
})

it.each(["first", "second"])("defends the router against a duplicate typed ID injected past transport during admission from %s", async id => {
  workers("first", "second")
  ask(command, { ...pwd, ...delegated("first") }, 7)
  ask(command, { ...pwd, ...delegated(id) }, 7)
  await settle()
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls).toEqual([[7, -32602, expect.any(String)]])
})

it("retires a nullable MCP callback during admission only on its pinned turn completion", async () => {
  workers("first")
  ask(mcp, { ...form, threadId: "first", turnId: null })
  const finish = (id: string) => emit({ kind: "notification", method: "turn/completed",
    params: { threadId: "first", turn: turn(id) } })
  finish("stale")
  expect(rpc.forget).not.toHaveBeenCalled()
  finish("worker-turn")
  await settle()
  expect(rpc.forget).toHaveBeenCalledWith(1)
  expect(rpc.replyError).not.toHaveBeenCalled()
  expect(app.requests.pending()).toEqual([])
})

it("rejects ambiguous nullable MCP callbacks and expired verification without routing details", async () => {
  const events = warnings()
  workers("first")
  emit({ kind: "notification", method: "turn/started", params: { threadId: "first", turn: turn("extra") } })
  ask(mcp, { ...form, threadId: "first", turnId: null })
  await settle()
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError).toHaveBeenCalledOnce()
  expect(events).toMatchObject([{ notice: { target: null, reason: "unassigned" } }])
})

it("retains a verified pending answer when metadata read capacity is exhausted", async () => {
  workers("first")
  ask(command, { ...pwd, ...delegated("first") })
  await settle()
  const original = key()
  const token = app.requests.pending()[0].source!.agentToken
  const pause = Promise.withResolvers<unknown>()
  rpc.call.mockReturnValue(pause.promise)
  const checks = Array.from({ length: 8 }, () => app.agents.verify(rpc, "first", "worker-turn"))
  await settle()
  expect(await answerWorker(original, approve, token)).toBe(503)
  expect(key()).toEqual(original)
  expect(rpc.replyError).not.toHaveBeenCalled()
  pause.resolve(null)
  await Promise.all(checks)
})

it("explains rejected worker menus and unknown shapes only under a verified parent", async () => {
  const events = warnings()
  workers("first")
  const details = { ...common, ...delegated("first"), command: "private-sentinel" }
  ask(command, details, 1)
  ask(command, { ...details, availableDecisions: null }, 2)
  ask(command, { ...details, availableDecisions: [] }, 3)
  ask(command, { ...details, availableDecisions: ["future"] }, 4)
  ask(command, { ...details, kind: "writeStdin" }, 5)
  ask("future", details, 6)
  ask("item/fileChange/requestApproval", { ...details, grantRoot: 42 }, 7)
  await settle()
  expect(app.requests.pending()).toEqual([])
  expect(rpc.replyError.mock.calls.map(([, code]) => code)).toEqual(Array(7).fill(-32601))
  expect(events.map(e => e.notice.reason)).toEqual(["missingChoices", "missingChoices", "missingChoices",
    "invalidChoices", "terminalInput", "unsupportedRequest", "unsupportedRequest"])
  expect(events.every(e => e.notice.target?.threadId === threadId)).toBe(true)
  expect(JSON.stringify(events)).not.toContain("private-sentinel")
})

it("never retries an uncertain delegated answer", async () => {
  workers("first")
  ask(command, { ...pwd, ...delegated("first") })
  await settle()
  const original = key()
  const token = app.requests.pending()[0].source!.agentToken
  rpc.reply.mockRejectedValueOnce(new Error("private-sentinel"))
  expect(await answerWorker(original, approve, token)).toBe(503)
  expect(await answerWorker(original, approve, token)).toBe(409)
  expect(rpc.reply).toHaveBeenCalledOnce()
})

it("binds file summaries to the exact delegated turn and item", async () => {
  workers("first", "second")
  const worker = delegated("first")
  for (const [threadId, turnId, itemId, path] of [
    ["first", "worker-turn", "item", "verified.txt"], ["first", "old", "item", "old.txt"],
    ["first", "worker-turn", "other", "other.txt"], ["second", "worker-turn", "item", "sibling.txt"],
  ]) emit({ kind: "notification", method: "item/fileChange/patchUpdated", params: {
    threadId, turnId, itemId, changes: [{ path, kind: { type: "add" }, diff: "private" }],
  } })
  ask("item/fileChange/requestApproval", { ...common, ...worker }, 1)
  await settle()
  expect(app.requests.pending()).toMatchObject([{ fileSummary: "Add verified.txt" }])
  expect(JSON.stringify(app.requests.pending())).not.toContain("private")
})
