#!/usr/bin/env node
import { closeSync, existsSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"

if (process.argv[2] !== "app-server") process.exit(1)
let initializations = 0
let initialized = false
let first
const send = frame => process.stdout.write(JSON.stringify(frame) + "\n")
const fixture = process.argv[1] + ".e2e"
const thread = existsSync(fixture) && {
  id: "backup", cwd: readFileSync(fixture, "utf8"), source: "cli", updatedAt: Math.floor(Date.now() / 1000),
  name: "Backup dry run " + "long-title-".repeat(10), ephemeral: false, status: { type: "idle" },
  preview: "Add a dry-run flag so I can preview which backups would be deleted.",
}
const input = createInterface({ input: process.stdin })
for await (const line of input) {
  const { id, method, params, result, error } = JSON.parse(line)
  const respond = value => send({ id, result: value })
  if (method === "initialize") {
    if (!params.clientInfo.name || !params.clientInfo.version) process.exit(1)
    initializations++
    respond({ codexHome: "/fake", platformFamily: "unix", platformOs: "linux", userAgent: "fake" })
  } else if (method === "initialized") {
    initialized = true
  } else if (!initialized) {
    process.exit(1)
  } else if (method === "account/read") {
    const local = existsSync(process.argv[1] + ".local")
    const missing = existsSync(process.argv[1] + ".missing")
    const result = { requiresOpenaiAuth: !local, account: missing || local ? null : { type: "apiKey" } }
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
  } else if (thread && method === "thread/list") {
    respond({ data: [thread] })
  } else if (thread && method === "thread/read") {
    respond({ thread })
  } else if (thread && method === "thread/unsubscribe") {
    respond({ status: "unsubscribed" })
  } else if (thread && method === "thread/turns/list") {
    respond({ data: [{ id: "preview", status: "completed", items: [
      { type: "userMessage", id: "prompt", content: [{ type: "text", text: thread.preview }] },
      { type: "agentMessage", id: "answer", text: [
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
    send({ id, error: { code: -32602, message: "private project secret" } })
  } else if (method === "echo") {
    respond(params)
  }
}
