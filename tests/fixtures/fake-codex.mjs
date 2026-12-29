#!/usr/bin/env node
import { closeSync, existsSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"

if (process.argv[2] !== "app-server") process.exit(1)
let initializations = 0
let clientVersion
let hello
const optionalCalls = []
let initialized = false
let first
const send = frame => process.stdout.write(JSON.stringify(frame) + "\n")
const fixture = process.argv[1] + ".e2e"
const thread = existsSync(fixture) && {
  id: "backup", modelProvider: "openai", sessionId: "backup", parentThreadId: null, cwd: readFileSync(fixture, "utf8"), source: "cli", updatedAt: Math.floor(Date.now() / 1000),
  name: "Backup dry run " + "long-title-".repeat(10), ephemeral: false, status: { type: "idle" },
  preview: "Add a dry-run flag so I can preview which backups would be deleted.",
}
const workers = new Map()
const threads = new Map()
const turns = new Map()
const receivedDecisions = []
const approvals = new Map()
const nativeReplies = []
let extra = []
const allThreads = () => [...extra, thread, ...threads.values()]
const findThread = id => workers.get(id) ?? allThreads().find(t => t.id === id)
let pluginFailure = false
let usageReads = 0
const completedCommands = []
let approvalId = 0
let starts = 0
let waiting
const input = createInterface({ input: process.stdin })
for await (const line of input) {
  const { id, method, params, result, error } = JSON.parse(line)
  const respond = value => send({ id, result: value })
  if (method?.startsWith("thread/sample") || method?.startsWith("thread/prediction") || method === "turn/interrupt") {
    optionalCalls.push({ id, method, params })
  }
  if (method === "initialize") {
    if (!params.clientInfo.name || !params.clientInfo.version) process.exit(1)
    hello = { method, params }
    clientVersion = params.clientInfo.version
    initializations++
    respond({ codexHome: "/fake", platformFamily: "unix", platformOs: "linux", userAgent: "fake",
      ...existsSync(process.argv[1] + ".subscription") && { userAgent: "codex_web_ui/0.172.0" } })
  } else if (method === "initialized") {
    initialized = true
  } else if (!initialized) {
    process.exit(1)
  } else if (method === "thread/sample") {
    if (!hello.params.capabilities?.experimentalApi || params.threadId === "unsupported") {
      send({ id, error: { code: -32601, message: "unsupported" } })
    } else if (params.threadId === "stale") {
      send({ id, error: { code: -32600, message: "stale" } })
    } else if (params.threadId !== "hold") {
      respond({ sourceTurnId: params.expectedTurnId, responseId: "response", text: "ok",
        inputTokens: null, cachedInputTokens: null, outputTokens: null })
    }
  } else if (method === "thread/sample/cancel") {
    respond({})
  } else if (method === "fixture/late") {
    send({ id: params.id, result: { sourceTurnId: "last", responseId: "response", text: "late" } })
    respond(true)
  } else if (method === "fixture/optional") {
    respond({ hello, optionalCalls })
  } else if (method === "fixture/account-changed") {
    send({ method: "account/updated", params: {} })
    respond({})
  } else if (method === "account/read") {
    const local = existsSync(process.argv[1] + ".local")
    const missing = existsSync(process.argv[1] + ".missing")
    const result = { requiresOpenaiAuth: !local, account: missing || local ? null : { type: existsSync(process.argv[1] + ".subscription") ? "chatgpt" : "apiKey" } }
    if (existsSync(process.argv[1] + ".flood")) {
      for (let i = 0; i < 257; i++) send({ method: "progress" })
    }
    if (existsSync(process.argv[1] + ".startup")) {
      const request = { id: "startup", method: "question", params: {} }
      const frames = [{ id, result }, request, { method: "progress", params: { count: 1 } }]
      process.stdout.write(frames.map(frame => JSON.stringify(frame)).join("\n") + "\n")
    } else {
      respond(result)
    }
  } else if (thread && ["thread/read", "thread/resume", "thread/name/set", "thread/turns/list", "turn/start"].includes(method)
      && !findThread(params.threadId)) {
    send({ id, error: { code: -32600, message: "thread not found: " + params.threadId } })
  } else if (thread && method === "fixture/pages") {
    extra = Array.from({ length: 20 }, (_, i) => ({ ...thread, id: "extra-" + i, name: "Other " + i, preview: "Other" }))
    respond(true)
  } else if (thread && method === "thread/name/set") {
    const found = findThread(params.threadId)
    found.name = params.name
    // Keep the successful-write scenario deterministic. A notification during
    // the post-write read is legitimately treated as a competing revision.
    send({ method: "thread/name/updated", params: { threadId: found.id, threadName: found.name } })
    respond({})
  } else if (thread && method === "thread/resume") {
    respond({ thread: findThread(params.threadId) })
  } else if (thread && method === "fixture/activity") {
    respond({ usageReads, completedCommands, nativeReplies })
  } else if (thread && method === "fixture/command") {
    const { threadId, item } = params
    const turn = turns.get(threadId)
    const index = turn.items.findIndex(previous => previous.id === item.id)
    if (index === -1) turn.items.push(item)
    else turn.items[index] = item
    send({ method: item.status === "inProgress" ? "item/started" : "item/completed",
      params: { threadId, turnId: turn.id, item } })
    respond(true)
  } else if (thread && method === "fixture/stream") {
    const { threadId, delta } = params
    send({ method: "item/agentMessage/delta", params: { threadId, turnId: turns.get(threadId).id, itemId: "table", delta } })
    respond(true)
  } else if (thread && method === "fixture/pluginsFail") {
    pluginFailure = true
    respond(true)
  } else if (thread && method === "plugin/installed") {
    if (pluginFailure) send({ id, error: { code: -32603, message: "Synthetic failure" } })
    else respond({ marketplaces: [], marketplaceLoadErrors: [] })
  } else if (thread && method === "account/rateLimits/read") {
    usageReads++
    respond({ rateLimits: { limitId: "codex", limitName: "Standard", planType: "plus",
      primary: { usedPercent: 70, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } })
  } else if (thread && method === "fixture/usage") {
    send({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex", primary: params } } })
    respond(true)
  } else if (thread && method === "thread/start") {
    const id = "chat-" + (threads.size + 1)
    const created = { ...thread, id, sessionId: id, cwd: params.cwd, source: "appServer", name: null, preview: "" }
    threads.set(id, created)
    respond({ thread: created })
  } else if (thread && method === "turn/start") {
    const chat = findThread(params.threadId)
    chat.preview = params.input[0].text
    chat.status = { type: "active" }
    const turn = { id: "turn-" + ++starts, status: "inProgress", items: [{
      type: "userMessage", id: "user-" + starts, clientId: params.clientUserMessageId, content: params.input,
    }] }
    turns.set(chat.id, turn)
    respond({ turn })
  } else if (thread && method === "turn/interrupt") {
    // Acknowledge receipt. Only the test can release the terminal frame.
    respond({})
  } else if (thread && method === "fixture/complete") {
    const { threadId, text } = params
    const turn = turns.get(threadId)
    if (turn?.status !== "inProgress") {
      respond(false)
      continue
    }
    const interrupted = optionalCalls.some(call => call.method === "turn/interrupt" &&
      call.params.threadId === threadId && call.params.turnId === turn.id)
    turn.status = interrupted ? "interrupted" : "completed"
    if (!interrupted) turn.items.push({ type: "agentMessage", id: "table", text })
    findThread(threadId).status = { type: "idle" }
    send({ method: "turn/completed", params: { threadId, turn } })
    respond(true)
  } else if (thread && method === "fixture/spawn") {
    const { threadId, childId, activity, nickname } = params
    const parent = findThread(threadId)
    const depth = 1 + (parent.source.subAgent?.thread_spawn.depth ?? 0)
    const turn = { id: childId + "-turn", status: "inProgress", items: [] }
    turns.set(childId, turn)
    workers.set(childId, { ...parent, id: childId, agentNickname: nickname ?? null, parentThreadId: threadId,
      source: { subAgent: { thread_spawn: { parent_thread_id: threadId, depth } } } })
    send({ method: "turn/started", params: { threadId: childId, turn } })
    const item = activity
      ? { type: "subAgentActivity", kind: "started", agentThreadId: childId, agentPath: "/synthetic" }
      : { type: "collabAgentToolCall", senderThreadId: threadId, receiverThreadIds: [childId],
          tool: "spawnAgent", status: "completed" }
    send({ method: "item/completed", params: { threadId, turnId: turns.get(threadId).id, item: { ...item, id: "spawn-" + childId } } })
    respond(true)
  } else if (thread && method === "fixture/approval") {
    const { threadId, scope } = params
    const turn = turns.get(threadId)
    if (turn?.status !== "inProgress" || !scope || typeof scope !== "object" || Array.isArray(scope)) {
      respond(false)
      continue
    }
    const requestId = "approval-" + ++approvalId
    approvals.set(requestId, { threadId, turn, command: scope.command, simulate: params.simulate })
    send({ id: requestId, method: "item/commandExecution/requestApproval", trace: { private: "trace" },
      params: { ...scope, threadId, turnId: turn.id } })
    respond(true)
  } else if (thread && typeof id === "string" && id.startsWith("approval-")) {
    // Record duplicates too, even after the first reply has settled this turn.
    receivedDecisions.push(error ?? result)
    const pending = approvals.get(id)
    nativeReplies.push({ threadId: pending?.threadId, decision: result?.decision, error: error?.code })
    if (!pending) continue
    approvals.delete(id)
    const { threadId, turn } = pending
    send({ method: "serverRequest/resolved", params: { threadId, requestId: id } })
    if (turns.get(threadId) !== turn || turn.status !== "inProgress") continue
    if (pending.simulate && result?.decision === "accept" && pending.command === "pwd") {
      completedCommands.push(pending.command)
      turn.items.push({ type: "commandExecution", id: "item", status: "completed", command: pending.command,
        aggregatedOutput: "/synthetic", exitCode: 0 })
    }
    turn.status = result?.decision === "cancel" ? "interrupted" : "completed"
    findThread(threadId).status = { type: "idle" }
    send({ method: "turn/completed", params: { threadId, turn } })
  } else if (thread && method === "fixture/question") {
    // Keep the delta out of stored history until completion. Reopening the
    // conversation has to merge the service's live output with the user item.
    const { threadId } = params
    const turnId = turns.get(threadId).id
    waiting = threadId
    send({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: "output", delta: "Checking files" } })
    send({ id: "consent", method: "mcpServer/elicitation/request", params: {
      threadId, serverName: "local", mode: "form", message: "Proceed?",
      requestedSchema: { type: "object", required: ["consent"],
        properties: { consent: { type: "boolean", title: "Consent", default: false } } },
    } })
    respond(true)
  } else if (thread && id === "consent") {
    receivedDecisions.push(error ?? result)
    if (!waiting) continue
    const turn = turns.get(waiting)
    turn.status = "completed"
    turn.items.push({ type: "agentMessage", id: "output", text: "Checking files" })
    findThread(waiting).status = { type: "idle" }
    send({ method: "turn/completed", params: { threadId: waiting, turn } })
    waiting = undefined
  } else if (thread && method === "fixture/status") {
    const active = allThreads().filter(t => t.status.type === "active").map(t => t.preview)
    respond({ receivedDecisions, active, starts, threads: threads.size })
  } else if (thread && method === "thread/list") {
    const all = allThreads().filter(t => t.preview &&
      (!params.includedThreadIds || params.includedThreadIds.includes(t.id)) &&
      (!params.searchTerm || (t.name || t.preview).includes(params.searchTerm)))
    const offset = Number(params.cursor || 0)
    const end = offset + (params.limit ?? all.length)
    respond({ data: all.slice(offset, end), nextCursor: end < all.length ? String(end) : null })
  } else if (thread && method === "thread/read") {
    respond({ thread: findThread(params.threadId) })
  } else if (thread && method === "thread/unsubscribe") {
    respond({ status: "unsubscribed" })
  } else if (thread && ["thread/turns/list", "thread/items/list"].includes(method) &&
      params.threadId === thread.id && existsSync(process.argv[1] + ".artifacts")) {
    const history = Array.from({ length: 21 }, (_, i) => ({
      id: "recent-" + i, status: "completed", items: [{ type: "agentMessage", id: "note-" + i, text: "Recent " + i }],
    }))
    history.push({ id: "documents", status: "completed", items: [
      ...Array.from({ length: 21 }, (_, i) => ({ type: "commandExecution", id: "step-" + i, command: "pwd" })),
      { type: "agentMessage", id: "documents-answer", text: readFileSync(process.argv[1] + ".artifacts", "utf8") },
    ] })
    if (turns.has(thread.id)) history.unshift(turns.get(thread.id))
    if (params.sortDirection === "asc") history.reverse()
    const rows = method === "thread/items/list"
      ? history.filter(t => !params.turnId || t.id === params.turnId).flatMap(t => t.items.map(item => ({ turnId: t.id, item })))
      : history.map(t => params.itemsView === "notLoaded" ? { ...t, itemsView: "notLoaded", items: [] } : t)
    const offset = Number(params.cursor || 0)
    const end = offset + (params.limit ?? rows.length)
    respond({ data: rows.slice(offset, end), nextCursor: end < rows.length ? String(end) : null })
  } else if (thread && method === "thread/turns/list" && turns.has(params.threadId)) {
    respond({ data: [turns.get(params.threadId)] })
  } else if (thread && method === "thread/turns/list" && params.threadId !== thread.id) {
    respond({ data: [] })
  } else if (thread && method === "thread/turns/list") {
    respond({ data: [{ id: "preview", status: "completed", items: [
      { type: "userMessage", id: "prompt", content: [{ type: "text", text: thread.preview }] },
      { type: "agentMessage", id: "answer", text: existsSync(process.argv[1] + ".preview") ? readFileSync(process.argv[1] + ".preview", "utf8") : [
        "Added a private preview to the backup script.", "", "```bash", "$ ./backup.sh --dry-run",
        "Would delete db-2026-11-18.sql.gz", "Would delete db-2026-11-19.sql.gz", "2 files · 148 MB · Nothing deleted", "```",
      ].join("\n") },
    ] }] })
  } else if (thread && method === "model/list") {
    respond({ data: [{ id: "astra", model: "astra", displayName: "GPT-6 Astra", isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: "high" }], defaultReasoningEffort: "high" }] })
  } else if (thread && method === "config/read") {
    respond({ config: { model: "astra", model_reasoning_effort: "high" } })
  } else if (method === "first") {
    first = id
  } else if (method === "second") {
    const line = JSON.stringify({ id, result: "second" })
    process.stdout.write(line.slice(0, 5))
    await new Promise(resolve => setTimeout(resolve, 10))
    process.stdout.write(line.slice(5) + "\n")
    send({ id: first, result: "first" })
  } else if (method === "fixture/clientVersion") {
    respond(clientVersion)
  } else if (method === "initializations") {
    respond(initializations)
  } else if (method === "status") {
    send({ method: "remoteControl/status/changed", params: { status: "disabled" }, emittedAtMs: 1798380589385 })
    respond(true)
  } else if (method === "ask") {
    send({ method: "progress", params: { count: 1 } })
    send({ id: "question", method: "question", params: {} })
    first = id
  } else if (id === "question") {
    send({ id: first, result: error ?? result })
  } else if (method === "exit") {
    process.exit(1)
  } else if (method === "pipe" || method === "final") {
    input.close()
    process.stdin.destroy()
    closeSync(0)
    if (method === "final") {
      send({ method: "finishing" })
      await new Promise(resolve => setTimeout(resolve, 50))
      respond(true)
      process.stdout.write(JSON.stringify({ method: "finished" }) + "\n", () => process.exit(0))
      break
    }
    setInterval(() => {}, 1000)
    respond(true)
  } else if (method === "malformed") {
    process.stderr.write("private project secret\n")
    process.stdout.write("private project secret\n")
  } else if (method === "invalid") {
    send({ id, method: "conflict", result: true })
  } else if (method === "error") {
    send({ id, error: { code: -32602, message: params.message ?? "private project secret" } })
  } else if (method === "echo") {
    respond(params)
  }
}
