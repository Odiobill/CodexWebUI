#!/usr/bin/env node
import { closeSync, existsSync } from "node:fs"
import { createInterface } from "node:readline"

if (process.argv[2] !== "app-server") process.exit(1)
let initializations = 0
let initialized = false
let first
const send = frame => process.stdout.write(JSON.stringify(frame) + "\n")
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
