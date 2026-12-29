import { parseCliVersion } from "../version.js"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import type { Config } from "../config.js"
import { account, clientInfo, decode, initialized } from "./protocol.js"

type Id = string | number
export type Frame =
  | { kind: "notification"; method: string; params: unknown }
  | { kind: "request"; id: Id; method: string; params: unknown }
  | { kind: "exit" }

export interface Rpc {
  readonly cliVersion?: string | null
  readonly generation: string
  call(method: string, params: unknown): Promise<unknown>
  checkSubscription?(): Promise<boolean>
  sample?(params: { model?: string; threadId: string; expectedTurnId: string; prompt: string; disableMcp: true }): {
    id: number; result: Promise<unknown>
  }
  forget?(id: Id): void
  reply(id: Id, value: unknown): void | Promise<void>
  replyError(id: Id, code: number, message: string): void | Promise<void>
  onFrame(fn: (frame: Frame) => void): () => void
  close(): Promise<void>
}

const maxBytes = 64 * 1024 * 1024
const maxPending = 256
const setup = "Check the Codex installation and configuration over SSH."
const login = "Sign in over SSH as the service user with codex login, then retry."

function lost(uncertain: boolean) {
  return Object.assign(new Error("Codex connection lost"), { code: "runtime_lost", uncertain })
}

function notify<T extends unknown[]>(listeners: Set<(...args: T) => void>, ...args: T) {
  for (const fn of listeners) {
    try {
      fn(...args)
    } catch {
      console.error("Codex frame subscriber failed")
    }
  }
}

class Connection implements Rpc {
  readonly generation = randomUUID()
  cliVersion: string | null = null
  private readonly child
  private readonly closed: Promise<void>
  private readonly listeners = new Set<(frame: Frame) => void>()
  private readonly pending = new Map<number, PromiseWithResolvers<unknown>>()
  private readonly requests = new Set<Id>()
  sample?: Rpc["sample"]
  private readonly samples = new Set<number>()
  private nextId = 0
  private ended = false
  private draining?: NodeJS.Timeout
  private startup: Frame[] | null = []
  private startupBytes = 0
  private ready = false
  private chunks: Buffer[] = []
  private bytes = 0
  private queue: { line: string; reply?: PromiseWithResolvers<void> }[] = []
  private readonly replies = new Set<PromiseWithResolvers<void>>()
  private queuedBytes = 0
  private blocked = false

  constructor(config: Config) {
    const child = this.child = spawn(config.codexPath, ["app-server"], { shell: false, stdio: "pipe" })
    this.closed = new Promise(resolve => child.once("close", resolve))
    child.stderr.resume()
    child.on("error", () => this.stop())
    child.on("exit", () => this.drain())
    child.stdin.on("error", () => this.drain())
    child.stdin.on("close", () => this.drain())
    child.stdout.on("error", () => this.stop())
    child.stdout.on("end", () => this.stop())
    child.stdout.on("close", () => this.stop())
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.receive(chunk)
      } catch {
        this.stop()
      }
    })
    child.stdin.on("drain", () => {
      this.blocked = false
      this.flush()
    })
  }

  async initialize() {
    const timeout = setTimeout(() => this.stop(), 15000)
    try {
      // Negotiation is connection-wide. Enabling a feature must never restart an active turn.
      const capabilities = { experimentalApi: true, requestAttestation: false }
      const hello = initialized.parse(await this.call("initialize", { clientInfo, capabilities }))
      this.cliVersion = parseCliVersion(hello.userAgent)
      this.send({ method: "initialized" })
      const state = account.parse(await this.call("account/read", { refreshToken: false }))
      if (state.requiresOpenaiAuth && !state.account) throw new Error(login)
      if (this.ended || this.draining) throw lost(false)
      if (state.account?.type === "chatgpt") this.enableSampling()
      return this
    } catch (error) {
      await this.close()
      if (error instanceof Error && error.message === login) throw error
      throw new Error(setup)
    } finally {
      clearTimeout(timeout)
    }
  }

  private receive(chunk: Buffer) {
    let start = 0
    while (!this.ended && start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end === -1 ? undefined : end)
      this.bytes += part.length
      if (this.bytes > maxBytes) throw new Error("Oversized Codex frame")
      this.chunks.push(part)
      if (end === -1) return
      const frame = decode(Buffer.concat(this.chunks, this.bytes))
      if (this.startup && "method" in frame) {
        this.startupBytes += this.bytes
        if (this.startupBytes > maxBytes || this.startup.length >= maxPending) {
          throw new Error("Too many startup frames")
        }
      }
      this.chunks = []
      this.bytes = 0
      this.dispatch(frame)
      start = end + 1
    }
  }

  private accountEpoch = 0
  private unsupported = false

  private enableSampling() {
    if (this.cliVersion !== "0.172.0" || this.unsupported || this.ended || this.draining) return
    this.sample = ({ threadId, expectedTurnId, prompt, model }) => {
      if (!this.sample) throw new Error("Sampling unavailable")
      if (this.samples.size >= 2) throw new Error("Sampling busy")
      const { id, result } = this.request("thread/sample", { threadId, expectedTurnId, prompt, model, disableMcp: true })
      this.samples.add(id)
      return { id, result: result.catch(error => {
        if (error.code === -32601) { this.unsupported = true; this.sample = undefined }
        throw error
      }).finally(() => { this.samples.delete(id) }) }
    }
  }

  async checkSubscription() {
    const epoch = this.accountEpoch
    const state = account.parse(await this.call("account/read", { refreshToken: false }))
    if (epoch !== this.accountEpoch) return false
    if (state.account?.type !== "chatgpt") this.sample = undefined
    else if (!this.sample) this.enableSampling()
    return !!this.sample
  }

  private dispatch(frame: ReturnType<typeof decode>) {
    if ("method" in frame) {
      const { method, params } = frame
      if ("id" in frame) {
        if (this.requests.has(frame.id) || this.requests.size >= maxPending) throw new Error("Invalid request")
        this.requests.add(frame.id)
        this.emit({ kind: "request", id: frame.id, method, params })
      } else {
        if (method === "account/updated") {
          this.accountEpoch++
          this.sample = undefined
          if (this.ready) void this.checkSubscription().catch(() => {})
        }
        this.emit({ kind: "notification", method, params })
      }
      return
    }
    if (typeof frame.id !== "number") throw new Error("Unexpected Codex response ID")
    const pending = this.pending.get(frame.id)
    if (!pending) throw new Error("Unexpected Codex response")
    this.pending.delete(frame.id)
    if ("error" in frame) {
      const { code, message } = frame.error
      // Keep only a fixed classification. Remote errors can include paths and conversation text.
      const category = /already has an active writer/i.test(message) ? "active_writer"
        : /^(?:approvalsReviewer|approvals_reviewer) (?:is )?(?:forbidden|disabled|not allowed) by (?:managed )?policy\.?$/i.test(message)
          ? "reviewer_restricted"
        : /invalid thread id:|thread (?:not loaded|not found|\S+ (?:not found|does not exist))|no rollout found for thread/i.test(message)
          ? "unknown_thread" : undefined
      pending.reject(Object.assign(new Error("Codex rejected the request"), { code, category }))
    } else {
      pending.resolve(frame.result)
    }
  }

  private send(frame: object, reply?: PromiseWithResolvers<void>) {
    if (this.ended || this.draining) throw lost(false)
    const line = JSON.stringify(frame) + "\n"
    const size = Buffer.byteLength(line)
    if (this.queue.length >= maxPending || this.queuedBytes + this.child.stdin.writableLength + size > maxBytes) {
      throw new Error("Codex write limit exceeded")
    }
    this.queue.push({ line, reply })
    this.queuedBytes += size
    this.flush()
  }

  private flush() {
    while (!this.ended && !this.draining && !this.blocked && this.queue.length) {
      const { line, reply } = this.queue.shift()!
      this.queuedBytes -= Buffer.byteLength(line)
      this.blocked = !this.child.stdin.write(line, reply && (error => {
        this.replies.delete(reply)
        if (error) reply.reject(lost(true))
        else reply.resolve()
      }))
    }
  }

  async call(method: string, params: unknown) {
    if (method === "thread/sample") throw new Error("Use the sampling capability")
    if (method === "thread/sample/cancel") {
      const requestId = params && typeof params === "object" && "requestId" in params && params.requestId
      if (typeof requestId !== "number" || !this.samples.has(requestId)) throw new Error("Unknown sample")
      params = { requestId }
    }
    return this.request(method, params).result
  }

  private request(method: string, params: unknown) {
    if (this.pending.size >= maxPending) throw new Error("Too many pending Codex calls")
    const id = ++this.nextId
    const pending = Promise.withResolvers<unknown>()
    this.send({ id, method, params })
    this.pending.set(id, pending)
    return { id, result: pending.promise }
  }

  private respond(id: Id, response: object) {
    if (this.ended) throw lost(false)
    if (!this.requests.has(id)) throw new Error("Unknown Codex request")
    const reply = Promise.withResolvers<void>()
    this.send({ id, ...response }, reply)
    this.requests.delete(id)
    this.replies.add(reply)
    return reply.promise
  }

  forget(id: Id) {
    this.requests.delete(id)
  }

  reply(id: Id, value: unknown) {
    return this.respond(id, { result: value ?? null })
  }

  replyError(id: Id, code: number, message: string) {
    return this.respond(id, { error: { code, message } })
  }

  onFrame(fn: (frame: Frame) => void) {
    this.listeners.add(fn)
    this.flushStartup()
    return () => this.listeners.delete(fn)
  }

  activate() {
    this.ready = true
    this.flushStartup()
  }

  private flushStartup() {
    if (!this.ready || !this.startup || !this.listeners.size) return
    const frames = this.startup
    this.startup = null
    for (const frame of frames) {
      if (this.ended) break
      this.emit(frame)
    }
  }

  private emit(frame: Frame) {
    if (this.startup) {
      this.startup.push(frame)
      return
    }
    notify(this.listeners, frame)
  }

  private drain() {
    if (this.ended || this.draining) return
    this.dropWrites()
    // Exit or a broken input pipe can precede the final stdout data.
    this.draining = setTimeout(() => this.stop(), 2000)
  }

  private dropWrites() {
    this.queue = []
    this.queuedBytes = 0
    for (const reply of this.replies) reply.reject(lost(true))
    this.replies.clear()
  }

  private stop(graceful = false) {
    if (this.ended) return
    this.ended = true
    this.sample = undefined
    clearTimeout(this.draining)
    if (this.child.pid && this.child.exitCode === null && this.child.signalCode === null) {
      if (graceful) {
        this.child.kill("SIGTERM")
        const timer = setTimeout(() => this.child.kill("SIGKILL"), 2000)
        void this.closed.then(() => clearTimeout(timer))
      } else {
        this.child.kill("SIGKILL")
      }
    }
    this.child.stdin.destroy()
    this.child.stdout.destroy()
    this.child.stderr.destroy()
    this.dropWrites()
    this.chunks = []
    for (const pending of this.pending.values()) pending.reject(lost(true))
    this.pending.clear()
    this.requests.clear()
    if (this.ready) this.emit({ kind: "exit" })
    this.startup = null
    this.listeners.clear()
  }

  close() {
    this.stop(true)
    return this.closed
  }
}

export async function connect(config: Config): Promise<Rpc> {
  const child = await new Connection(config).initialize()
  child.activate()
  return child
}

export class Runtime {
  private rpc: Rpc | null = null
  private child?: Connection
  private starting?: Promise<void>
  private timer?: NodeJS.Timeout
  private attempts = 0
  private stopped = false
  private message = "Codex is offline"
  private readonly listeners = new Set<(frame: Frame, rpc: Rpc) => void>()

  constructor(private readonly config: Config) {}

  get current() {
    return this.rpc
  }

  get status() {
    return { generation: this.rpc?.generation ?? null, message: this.message }
  }

  onFrame(fn: (frame: Frame, rpc: Rpc) => void) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  retry() {
    if (this.stopped || this.rpc || this.starting) return this.starting
    clearTimeout(this.timer)
    this.attempts = 0
    return this.start()
  }

  private start() {
    this.message = "Connecting to Codex"
    this.starting = this.launch().finally(() => {
      this.starting = undefined
    })
    return this.starting
  }

  private async launch() {
    // A retry can arrive while the previous process is still exiting.
    await this.child?.close()
    if (this.stopped) return
    try {
      const child = this.child = new Connection(this.config)
      let started = 0
      child.onFrame(frame => {
        if (frame.kind === "exit") {
          this.rpc = null
          if (Date.now() - started > 60000) this.attempts = 0
          this.restart("Codex connection lost")
        }
        notify(this.listeners, frame, child)
      })
      await child.initialize()
      if (this.stopped) return
      this.rpc = child
      this.message = "Connected"
      started = Date.now()
      child.activate()
    } catch (error) {
      if (error instanceof Error && error.message === login) this.message = login
      else this.restart(setup)
    }
  }

  private restart(message: string) {
    this.message = message
    if (this.stopped || this.attempts >= 5) return
    const delay = 250 * 2 ** this.attempts++
    this.timer = setTimeout(() => this.start(), delay)
  }

  async close() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.child?.close()
    await this.starting
    this.listeners.clear()
  }
}
