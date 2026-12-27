import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { sendSchema, type Receipt, type Send, type Target } from "../../shared/api.js"
import type { createOperations } from "../operations.js"
import { HistoryError } from "./history.js"
import type { Rpc } from "./transport.js"

const id = z.string().min(1)
const started = z.object({ thread: z.object({ id, cwd: z.string() }) })
const turn = z.object({ id, status: z.string().optional() })
const completed = z.object({ threadId: id, turn })
type Work = Target & { rpc: Rpc; turnId?: string; completed?: string }

function stale() {
  return new HistoryError(409, "Turn changed. Refresh the conversation.")
}

export function createTurns(app: FastifyInstance, operations: ReturnType<typeof createOperations>) {
  const work = new Map<string, Work>()
  const locks = new Set<string>()
  const projects = new Map<string, string>()

  function verify(rpc: Rpc) {
    if (app.runtime.current !== rpc) throw new HistoryError(503, "Codex restarted", true)
  }

  function requireActive(target: Target, turnId: string, rpc: Rpc) {
    const current = work.get(target.threadId)
    if (!current || current.rpc !== rpc || current.projectId !== target.projectId || current.turnId !== turnId) {
      throw stale()
    }
  }

  async function release(current: Work) {
    if (work.get(current.threadId) !== current) return
    work.delete(current.threadId)
    app.requests.release(current.rpc, current.threadId)
    if (app.runtime.current === current.rpc) {
      // The mutation already completed. A cleanup error must never turn it into a retry.
      await app.history.release(current).catch(() => {})
    }
  }

  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") {
      for (const [key, value] of work) if (value.rpc === rpc) work.delete(key)
      return
    }
    if (frame.kind !== "notification" || frame.method !== "turn/completed") return
    const event = completed.safeParse(frame.params)
    if (!event.success) return
    const current = work.get(event.data.threadId)
    if (!current || current.rpc !== rpc) return
    if (!current.turnId) current.completed = event.data.turn.id
    else if (current.turnId === event.data.turn.id) void release(current)
  })

  async function submit(raw: Send): Promise<Receipt> {
    const parsed = sendSchema.safeParse(raw)
    if (!parsed.success) throw new HistoryError(400, "Invalid submission")
    const input = parsed.data
    const { projectId, opId, expectedTurnId, text, choice } = input
    const rpc = app.runtime.current
    const previous = operations.begin(input, rpc?.generation)
    if (previous) return previous
    if (!rpc) throw new HistoryError(503, "Codex is offline", true)
    projects.set(opId, projectId)
    let threadId = input.threadId
    let locked = false
    let current: Work | undefined
    let phase = "reserved"
    let sent = false
    try {
      if (threadId) {
        if (locks.has(threadId)) throw stale()
        locks.add(threadId)
        locked = true
      }
      const project = await app.projects.requireProject(projectId)
      verify(rpc)
      if (!threadId) {
        phase = "create"
        operations.save(opId, phase, "pending")
        sent = true
        const { thread } = started.parse(await rpc.call("thread/start", { cwd: project.path }))
        threadId = thread.id
        sent = false
        operations.save(opId, phase, "pending", threadId)
        if (thread.cwd !== project.path || locks.has(threadId)) throw stale()
        locks.add(threadId)
        locked = true
      }
      const target = { projectId, threadId }
      const params = { threadId, input: [{ type: "text", text }], clientUserMessageId: opId }
      if (expectedTurnId) {
        requireActive(target, expectedTurnId, rpc)
        phase = "steer"
        operations.save(opId, phase, "pending", threadId, expectedTurnId)
        sent = true
        const response = z.object({ turnId: id }).parse(await rpc.call("turn/steer", { ...params, expectedTurnId }))
        if (response.turnId !== expectedTurnId) throw stale()
        return operations.save(opId, phase, "accepted", threadId, response.turnId)
      }
      if (work.has(threadId)) throw stale()
      if (input.threadId) {
        if (operations.retryEmpty(target)) {
          const thread = await app.history.checkStarted(target, rpc)
          if (thread.status.type !== "idle" || thread.preview.trim()) await app.history.resume(target)
        } else {
          await app.history.resume(target)
        }
      }
      verify(rpc)
      current = { ...target, rpc }
      work.set(threadId, current)
      await app.projects.requireProject(projectId)
      verify(rpc)
      phase = "start"
      operations.save(opId, phase, "pending", threadId)
      sent = true
      const result = await rpc.call("turn/start", { ...params, ...choice })
      const response = z.object({ turn }).parse(result).turn
      current.turnId = response.id
      const receipt = operations.save(opId, phase, "accepted", threadId, response.id)
      if (current.completed !== response.id && app.runtime.current === rpc) {
        app.live.accepted(target, result, input)
      }
      if (current.completed === response.id || (response.status && response.status !== "inProgress")) {
        await release(current)
      }
      return receipt
    } catch (error) {
      const known = error instanceof Error && (("code" in error && typeof error.code === "number") ||
        ("uncertain" in error && error.uncertain === false))
      const state = sent && !known ? "uncertain" : "rejected"
      const receipt = operations.save(opId, phase, state, threadId, sent ? expectedTurnId : undefined)
      if (current) await release(current)
      if (!sent) throw error
      if (known && expectedTurnId) throw stale()
      if (error instanceof Error && "code" in error && error.code === "runtime_lost" && known) {
        throw new HistoryError(503, "Codex disconnected", true)
      }
      return receipt
    } finally {
      if (locked && threadId) locks.delete(threadId)
      projects.delete(opId)
    }
  }

  async function lookup(opId: string): Promise<Receipt> {
    const row = operations.lookup(opId)
    if (!row) throw new HistoryError(404, "Unknown operation")
    if (row.state !== "uncertain" || row.settledAt !== null || !app.runtime.current) return operations.receipt(row)
    const { projectId, threadId } = row
    if (threadId) {
      const history = await app.history.read({ projectId, threadId }).catch(async error => {
        // An empty rollout can disappear from the native index on restart.
        if (!(error instanceof HistoryError) || error.statusCode !== 404) throw error
        await app.history.list(projectId, "")
        return null
      })
      const match = history?.items.find(t => t.items.some(item => item.type === "userMessage" && item.clientId === opId))
      if (match) return operations.save(opId, "reviewed", "accepted", threadId, match.id)
    } else {
      await app.history.list(projectId, "")
    }
    // Absence from the latest page never proves rejection. Keep the warning and deduplication key.
    return operations.save(opId, "reviewed", "uncertain", threadId ?? undefined, row.turnId ?? undefined)
  }

  async function stop(target: Target, turnId: string): Promise<void> {
    const { threadId } = target
    const rpc = app.runtime.current
    if (!rpc) throw new HistoryError(503, "Codex is offline", true)
    if (locks.has(threadId)) throw stale()
    locks.add(threadId)
    try {
      await app.projects.requireProject(target.projectId)
      verify(rpc)
      requireActive(target, turnId, rpc)
      try {
        await rpc.call("turn/interrupt", { threadId, turnId })
      } catch {
        verify(rpc)
        throw stale()
      }
    } finally {
      locks.delete(threadId)
    }
  }

  return {
    submit, stop, lookup,
    active: (threadId: string) => work.get(threadId)?.turnId,
    target(threadId: string): Target | undefined {
      const current = work.get(threadId)
      if (current) return { threadId, projectId: current.projectId }
    },
    busy: (id: string) => [...projects.values()].includes(id) || [...work.values()].some(t => t.projectId === id),
  }
}
