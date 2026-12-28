import { randomUUID } from "node:crypto"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import type { Target } from "../../shared/api.js"
import type { Registration } from "../projects.js"
import type { Frame, Rpc } from "./transport.js"

export type AgentOrigin = {
  target: Target
  depth: number
  threadId: string
  turnId: string
  parentId: string
  rootTurnId: string
  agentToken: string
}

const id = z.string().min(1).max(256)
const turn = z.object({ threadId: id, turn: z.object({ id, status: z.string().optional() }) })
const spawn = z.object({ threadId: id, turnId: id, item: z.discriminatedUnion("type", [
  z.object({ type: z.literal("collabAgentToolCall"), tool: z.literal("spawnAgent"), status: z.literal("completed"),
    senderThreadId: id, receiverThreadIds: z.array(id).length(1) }),
  z.object({ type: z.literal("subAgentActivity"), kind: z.literal("started"), agentThreadId: id }),
]) })
const source = z.strictObject({ thread_spawn: z.object({ parent_thread_id: id, depth: z.int() }) })
const workerSource = z.union([z.strictObject({ subAgent: source }), z.strictObject({ subagent: source })])
const metadata = z.object({ thread: z.object({
  id, sessionId: id, cwd: z.string(), parentThreadId: id.nullable(), source: z.unknown(),
  archived: z.literal(false).optional(), ephemeral: z.literal(false).optional(),
}) })

type Root = { target: Target; turnId: string; registration: Promise<Registration | null> }
type Link = { label: string; parentId: string; parentTurn: string; token: string; root?: Root; witnessed?: boolean; conflict?: boolean }

function generation(rpc: Rpc) {
  return { rpc, sequence: 0, roots: new Map<string, Root>(), links: new Map<string, Link>(),
    completed: new Set<string>(), retained: new Map<string, number>(),
    active: new Map<string, Set<string>>(), reads: 0, waiting: new Map<() => void, string>() }
}
type Generation = ReturnType<typeof generation>

function uniqueTurn(g: Generation, threadId: string) {
  const turns = g.active.get(threadId)
  if (!turns) return undefined
  return turns.size === 1 ? turns.values().next().value! : null
}

export function createAgents(app: FastifyInstance) {
  let current: Generation | undefined
  function state(rpc: Rpc) {
    if (rpc !== app.runtime.current) return
    if (current?.rpc !== rpc) {
      const previous = current
      current = generation(rpc)
      previous?.waiting.forEach((_, check) => check())
    }
    return current
  }

  function overflow() {
    app.live.publish({ type: "unsupported", summaryId: randomUUID(), notice: {
      id: randomUUID(), target: null, turnId: null, reason: "trackingFull", count: 1, dismissed: false,
    } })
  }

  // Reserve once for either arrival order. Never evict a live linked worker or an ancestor.
  function retain(g: Generation, threadId: string) {
    if (g.retained.has(threadId)) return true
    if (g.retained.size >= 128) {
      const pinned = new Set(g.waiting.values())
      for (const link of g.links.values()) pinned.add(link.parentId)
      for (const [id, since] of g.retained) {
        if (pinned.has(id)) continue
        const active = g.active.get(id)
        if (active && (active.size !== 1 || g.links.has(id))) continue
        if (active && Date.now() - since < 3000) continue
        g.retained.delete(id)
        g.links.delete(id)
        g.active.delete(id)
        break
      }
      if (g.retained.size >= 128) {
        overflow()
        return false
      }
    }
    g.retained.set(threadId, Date.now())
    return true
  }

  function witness(g: Generation, link: Link) {
    const owner = g.roots.get(link.parentId)
    if (owner?.turnId === link.parentTurn) link.root = owner
    if (uniqueTurn(g, link.parentId) === link.parentTurn) link.witnessed = true
  }

  function root(rpc: Rpc, target: Target, turnId: string) {
    const g = state(rpc)
    if (!g) return
    const conflicting = g.links.get(target.threadId)
    if (conflicting) {
      conflicting.conflict = true
      return
    }
    // A linked worker keeps its own reference to the original confirmed turn.
    g.active.delete(target.threadId)
    g.retained.delete(target.threadId)
    g.roots.delete(target.threadId)
    if (g.roots.size >= 128) g.roots.delete(g.roots.keys().next().value!)
    g.roots.set(target.threadId, { target, turnId,
      registration: app.projects.requireRegistration(target.projectId).catch(() => null) })
    for (const link of g.links.values()) if (link.parentId === target.threadId) witness(g, link)
    g.waiting.forEach((_, check) => check())
  }

  function observe(rpc: Rpc, frame: Frame) {
    if (frame.kind === "exit") {
      if (current?.rpc === rpc) {
        const previous = current
        current = undefined
        previous.waiting.forEach((_, check) => check())
      }
      return
    }
    if (frame.kind !== "notification") return
    const g = state(rpc)
    if (!g) return
    if (frame.method === "turn/started" || frame.method === "turn/completed") {
      const event = turn.safeParse(frame.params).data
      if (!event) return
      const { threadId, turn: value } = event
      if (g.roots.has(threadId)) return
      const key = JSON.stringify([threadId, value.id])
      if (frame.method === "turn/started" && value.status === "inProgress") {
        if (g.completed.has(key) || !retain(g, threadId)) return
        const turns = g.active.get(threadId)
        if (!turns) g.active.set(threadId, new Set([value.id]))
        else if (turns.size && !turns.has(value.id)) {
          if (turns.size >= 8) {
            // An empty set quarantines an untrackable overlap until runtime replacement.
            turns.clear()
            overflow()
          } else turns.add(value.id)
        }
        for (const link of g.links.values()) if (link.parentId === threadId) witness(g, link)
      } else if (frame.method === "turn/completed") {
        if (g.completed.size >= 256) g.completed.delete(g.completed.values().next().value!)
        g.completed.add(key)
        const turns = g.active.get(threadId)
        if (turns?.delete(value.id) && !turns.size) g.active.delete(threadId)
      }
    } else if (frame.method === "item/completed" || frame.method === "item/started") {
      const event = spawn.safeParse(frame.params).data
      if (!event) return
      const { item, threadId: parentId, turnId: parentTurn } = event
      if (item.type === "collabAgentToolCall" &&
        (frame.method !== "item/completed" || item.senderThreadId !== parentId)) return
      const child = item.type === "subAgentActivity" ? item.agentThreadId : item.receiverThreadIds[0]
      const existing = g.links.get(child)
      if (existing) {
        if (existing.parentId !== parentId || existing.parentTurn !== parentTurn) existing.conflict = true
      } else {
        if (g.roots.has(child) || !retain(g, child)) return
        const link = { parentId, parentTurn, label: `Agent ${++g.sequence}`, token: randomUUID() }
        witness(g, link)
        g.links.set(child, link)
      }
    } else return
    g.waiting.forEach((_, check) => check())
  }

  function chain(g: Generation, threadId: string) {
    const path = new Map<string, Link>()
    let next = threadId
    while (path.size < 8) {
      const link = g.links.get(next)
      if (!link || link.conflict || path.has(next) || g.roots.has(next)) return
      path.set(next, link)
      if (link.root) return { path, owner: link.root }
      if (!link.witnessed) return
      next = link.parentId
    }
  }

  async function validate(g: Generation, { path, owner }: NonNullable<ReturnType<typeof chain>>, live: () => boolean, onBusy?: () => void) {
    const registration = await owner.registration
    if (!registration) return false
    const { target } = owner
    let session: string | undefined
    const threads = [target.threadId, ...Array.from(path.keys()).reverse()]
    for (const [depth, threadId] of threads.entries()) {
      if (!live()) return false
      if (g.reads >= 8) {
        onBusy?.()
        overflow()
        return false
      }
      // A caller timeout cannot cancel a stdio request. Only settlement frees its slot.
      g.reads++
      let result: unknown
      try {
        result = await g.rpc.call("thread/read", { threadId, includeTurns: false })
      } finally { g.reads-- }
      const { thread } = metadata.parse(result)
      if (thread.id !== threadId || thread.cwd !== registration.path || (session && thread.sessionId !== session)) return false
      session = thread.sessionId
      const link = path.get(threadId)
      if (!link) {
        if (thread.parentThreadId !== null || typeof thread.source !== "string" ||
          !["appServer", "cli", "vscode"].includes(thread.source)) return false
      } else {
        const parsed = workerSource.parse(thread.source)
        const info = ("subAgent" in parsed ? parsed.subAgent : parsed.subagent).thread_spawn
        if (thread.parentThreadId !== link.parentId || info.parent_thread_id !== link.parentId ||
          info.depth !== depth) return false
      }
    }
    const now = await app.projects.requireRegistration(target.projectId)
    return now.path === registration.path && now.inode === registration.inode && now.device === registration.device
  }

  async function verify(rpc: Rpc, threadId: string, turnId: string | null, onBusy?: () => void): Promise<AgentOrigin | null> {
    const g = state(rpc)
    if (!g) return null
    // A nullable MCP callback belongs only to the unique turn live at arrival.
    const expected = turnId ?? uniqueTurn(g, threadId)
    if (!expected) return null
    if (g.waiting.size >= 128) {
      onBusy?.()
      overflow()
      return null
    }
    return new Promise(resolve => {
      let checking = false
      let done = false
      const finish = (result: AgentOrigin | null) => {
        done = true
        clearTimeout(timer)
        g.waiting.delete(check)
        resolve(result)
      }
      const timer = setTimeout(() => finish(null), 3000)
      const check = () => {
        if (current !== g || rpc !== app.runtime.current) return finish(null)
        if (g.completed.has(JSON.stringify([threadId, expected]))) return finish(null)
        const active = uniqueTurn(g, threadId)
        if (active === null || (active && active !== expected)) return finish(null)
        if (!active || checking) return
        const evidence = chain(g, threadId)
        if (!evidence) return
        checking = true
        const { path, owner } = evidence
        const link = path.get(threadId)!
        const live = () => !done && current === g && rpc === app.runtime.current &&
          uniqueTurn(g, threadId) === active && chain(g, threadId)?.owner === owner
        void validate(g, evidence, live, onBusy).then(valid => finish(valid && live() ? {
          target: owner.target, rootTurnId: owner.turnId, threadId, turnId: active, depth: path.size,
          parentId: link.parentId, agentToken: link.token,
        } : null), () => finish(null))
      }
      g.waiting.set(check, threadId)
      check()
    })
  }

  function source(rpc: Rpc, origin: AgentOrigin) {
    const g = state(rpc)
    if (!g || uniqueTurn(g, origin.threadId) !== origin.turnId) return
    const evidence = chain(g, origin.threadId)
    const link = evidence?.path.get(origin.threadId)
    if (!link || link.token !== origin.agentToken || evidence?.owner.target !== origin.target ||
      evidence.owner.turnId !== origin.rootTurnId) return
    return { agentToken: link.token, label: link.label, via: evidence.path.get(link.parentId)?.label }
  }

  function activeTurn(rpc: Rpc, threadId: string) {
    const g = state(rpc)
    return g && uniqueTurn(g, threadId)
  }

  return { root, observe, verify, source, activeTurn }
}
