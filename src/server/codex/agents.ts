import { randomUUID } from "node:crypto"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { HistoryError, normalizedItem, patchUpdated } from "./history.js"
import type { Activity, AgentStop } from "../../shared/agents.js"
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
  role?: string
}

const id = z.string().min(1).max(256)
const fileEvent = z.object({ threadId: id, turnId: id, itemId: id.optional(),
  item: z.object({ type: z.literal("fileChange"), id }).passthrough().optional() })
const closed = z.object({ threadId: id })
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
  agentRole: z.unknown().optional(),
  archived: z.literal(false).optional(), ephemeral: z.literal(false).optional(),
}) })

type Root = { status: Activity["parent"]; target: Target; turnId: string; registration: Promise<Registration | null> }
type Stop = { turnId: string; state: "stopping" | "unknown" }
type Link = {
  label: string; parentId: string; parentTurn: string; token: string
  checked?: string; root?: Root; witnessed?: boolean; conflict?: boolean
  stop?: Stop
  ancestorRevision: number; invalidation: number
}

function generation(rpc: Rpc) {
  return { rpc, files: new Map<string, string>(), scheduled: false, scanning: false, sequence: 0,
    roots: new Map<string, Root>(), links: new Map<string, Link>(),
    verified: new Map<string, { origin: AgentOrigin; turnToken: string }>(), published: new Map<string, Activity>(),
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
      app.requests?.reconcile(rpc)
      refresh()
      return
    }
    // A linked worker keeps its own reference to the original confirmed turn.
    g.active.delete(target.threadId)
    g.retained.delete(target.threadId)
    g.roots.delete(target.threadId)
    if (g.roots.size >= 128) g.roots.delete(g.roots.keys().next().value!)
    g.roots.set(target.threadId, { target, turnId, status: "working",
      registration: app.projects.requireRegistration(target.projectId).catch(() => null) })
    for (const link of g.links.values()) if (link.parentId === target.threadId) witness(g, link)
    refresh()
    schedule(g)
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
    // Retain only normalized path summaries for matching callbacks. Never store diffs or child transcripts.
    if (frame.method === "item/fileChange/patchUpdated" || frame.method === "item/started" || frame.method === "item/completed") {
      const file = fileEvent.safeParse(frame.params).data
      if (file && uniqueTurn(g, file.threadId) === file.turnId) {
        const item = frame.method === "item/fileChange/patchUpdated" ? patchUpdated.safeParse(frame.params).data
          : normalizedItem.safeParse(file.item).data
        const itemId = frame.method === "item/fileChange/patchUpdated" ? file.itemId : file.item?.id
        if (itemId) {
          const key = JSON.stringify([file.threadId, file.turnId, itemId])
          g.files.delete(key)
          if (g.files.size >= 128) g.files.delete(g.files.keys().next().value!)
          if (item?.text && item.text.length <= 8192) g.files.set(key, item.text)
          app.requests?.refreshFile(rpc, file.threadId, file.turnId, itemId)
        }
        return
      }
    }
    if (frame.method === "thread/closed") {
      const threadId = closed.safeParse(frame.params).data?.threadId
      if (!threadId) return
      for (const [id, link] of g.links) {
        const evidence = chain(g, id)
        if (!evidence || !(evidence.path.has(threadId) || evidence.owner.target.threadId === threadId)) continue
        // Keep the ancestry, but fence all previous checks and browser confirmations.
        if (id !== threadId) link.ancestorRevision++
        link.token = randomUUID()
        link.checked = undefined
      }
      for (const turnId of g.active.get(threadId) ?? []) rememberCompletion(g, threadId, turnId)
      g.active.delete(threadId)
      app.requests?.release(rpc, threadId)
    } else if (frame.method === "turn/started" || frame.method === "turn/completed") {
      const event = turn.safeParse(frame.params).data
      if (!event) return
      const { threadId, turn: value } = event
      const owner = g.roots.get(threadId)
      if (owner) {
        if (owner.turnId === value.id && frame.method === "turn/completed") finishRoot(rpc, threadId, value.id, value.status)
        return
      }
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
        app.requests?.release(rpc, threadId, value.id)
        rememberCompletion(g, threadId, value.id)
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
        const link = { parentId, parentTurn, ancestorRevision: 0, invalidation: 0, label: `Agent ${++g.sequence}`, token: randomUUID() }
        witness(g, link)
        g.links.set(child, link)
      }
    } else return
    app.requests?.reconcile(rpc, frame.method === "thread/closed")
    refresh()
    schedule(g)
    g.waiting.forEach((_, check) => check())
  }

  function rememberCompletion(g: Generation, threadId: string, turnId: string) {
    if (g.completed.size >= 256) g.completed.delete(g.completed.values().next().value!)
    g.completed.add(JSON.stringify([threadId, turnId]))
  }

  function projects(available: Set<string>) {
    const g = current
    if (!g || g.rpc !== app.runtime.current) return
    let changed = false
    for (const [id, owner] of g.roots) {
      if (!available.has(owner.target.projectId)) g.roots.delete(id)
    }
    for (const link of g.links.values()) {
      if (link.root && !available.has(link.root.target.projectId) && !link.conflict) {
        link.conflict = true
        changed = true
      }
    }
    if (changed) {
      app.requests.reconcile(g.rpc)
      refresh()
    }
  }

  // Check idle workers too. Yield to callbacks and reserve at most one read for background work.
  function schedule(g: Generation) {
    if (g.scheduled || g.scanning) return
    g.scheduled = true
    setImmediate(async () => {
      g.scheduled = false
      g.scanning = true
      while (current === g && app.runtime.current === g.rpc) {
        const candidate = [...g.links].find(([id, link]) => {
          const active = uniqueTurn(g, id)
          return active && link.checked !== active && chain(g, id)
        })
        if (!candidate) break
        const [id, link] = candidate
        link.checked = uniqueTurn(g, id)!
        await verify(g.rpc, id, link.checked)
      }
      g.scanning = false
    })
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
    let role: string | undefined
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
        if (depth === path.size && typeof thread.agentRole === "string" && thread.agentRole.length <= 64 &&
          /^[\p{L}\p{N} _-]+$/u.test(thread.agentRole)) {
          role = thread.agentRole.trim() || undefined
        }
      }
    }
    const now = await app.projects.requireRegistration(target.projectId)
    if (now.path !== registration.path || now.inode !== registration.inode || now.device !== registration.device) return false
    return { role }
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
      let checked: Link | undefined
      let checkedToken: string | undefined
      let busy = false
      let checking = false
      let done = false
      const finish = (result: AgentOrigin | null) => {
        if (done) return
        if (checked && checked.token === checkedToken && current === g && rpc === app.runtime.current) {
          if (!result && !busy && g.verified.get(threadId)?.origin.turnId === expected) {
            checked.invalidation++
            checked.token = randomUUID()
            app.requests?.reconcile(rpc)
            refresh()
          }
        }
        if (result && g.verified.get(threadId)?.origin.turnId !== result.turnId) {
          g.verified.set(threadId, { origin: result, turnToken: randomUUID() })
          refresh()
        }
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
        checked = link
        checkedToken = link.token
        const { ancestorRevision, invalidation } = link
        link.checked = active
        const live = () => !done && current === g && rpc === app.runtime.current &&
          link.token === checkedToken && uniqueTurn(g, threadId) === active && chain(g, threadId)?.owner === owner
        void validate(g, evidence, live, () => {
          busy = true
          onBusy?.()
        }).catch(() => null).then(valid => {
          // A second ancestor can close mid-read. Require a complete fresh pass
          // within the original timeout, without accepting the previous proof.
          if (!done && ancestorRevision !== link.ancestorRevision && invalidation === link.invalidation) {
            checking = false
            return check()
          }
          finish(valid && live() ? {
            target: owner.target, rootTurnId: owner.turnId, threadId, turnId: active, depth: path.size,
            parentId: link.parentId, agentToken: link.token, role: valid.role,
          } : null)
        })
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

  function fileSummary(rpc: Rpc, origin: AgentOrigin, itemId: string) {
    return state(rpc)?.files.get(JSON.stringify([origin.threadId, origin.turnId, itemId]))
  }

  function terminal(rpc: Rpc, params: unknown) {
    const event = turn.safeParse(params).data
    if (!event || !["completed", "failed"].includes(event.turn.status ?? "")) return
    const worker = state(rpc)?.verified.get(event.threadId)
    if (!worker || worker.origin.turnId !== event.turn.id || !source(rpc, worker.origin)) return
    return { target: worker.origin.target, turnToken: worker.turnToken,
      kind: event.turn.status === "completed" ? "worker" as const : "attention" as const }
  }

  function activeTurn(rpc: Rpc, threadId: string) {
    const g = state(rpc)
    return g && uniqueTurn(g, threadId)
  }

  function finishRoot(rpc: Rpc, threadId: string, turnId: string, status?: string) {
    const owner = state(rpc)?.roots.get(threadId)
    if (!owner || owner.turnId !== turnId) return
    owner.status = status === "completed" || status === "interrupted" || status === "failed" ? status : "unknown"
    refresh()
  }

  async function reconcileStop(g: Generation, threadId: string, link: Link, stop: Stop) {
    if (g.reads >= 8) return overflow()
    g.reads++
    try {
      const result = await g.rpc.call("thread/turns/list", {
        threadId, sortDirection: "desc", limit: 1, itemsView: "notLoaded",
      })
      const latest = z.object({ data: z.array(turn.shape.turn).length(1) }).parse(result).data[0]
      if (current !== g || app.runtime.current !== g.rpc || link.stop !== stop ||
        uniqueTurn(g, threadId) !== stop.turnId || latest.id !== stop.turnId) return
      if (latest.status === "inProgress") {
        const worker = g.verified.get(threadId)
        if (!worker || !source(g.rpc, worker.origin)) return
        worker.turnToken = randomUUID()
        link.stop = undefined
        refresh()
      } else if (["completed", "failed", "interrupted"].includes(latest.status ?? "")) {
        observe(g.rpc, { kind: "notification", method: "turn/completed", params: { threadId, turn: latest } })
      }
    } catch {
      // Without a fresh native status the interruption remains uncertain.
    } finally { g.reads-- }
  }

  async function stopAgent(input: AgentStop, valid: () => boolean): Promise<void> {
    const stale = () => new HistoryError(409, "Agent changed. Review current activity.")
    const g = current
    if (!g || g.rpc !== app.runtime.current || g.rpc.generation !== input.generation) throw stale()
    const worker = [...g.verified.values()].find(value => value.turnToken === input.turnToken)
    if (!worker) throw stale()
    const { origin } = worker
    const { target, threadId, turnId } = origin
    const link = g.links.get(threadId)
    if (!link || input.agentToken !== origin.agentToken || input.projectId !== target.projectId ||
      input.threadId !== target.threadId || link.stop?.turnId === turnId || !source(g.rpc, origin)) throw stale()
    if (!valid()) throw new HistoryError(401, "Session expired")
    const verified = await verify(g.rpc, threadId, turnId)
    if (!valid()) throw new HistoryError(401, "Session expired")
    if (!verified || g.verified.get(threadId) !== worker || worker.turnToken !== input.turnToken ||
      !source(g.rpc, origin) || link.stop?.turnId === turnId) throw stale()
    const stop: Stop = { turnId, state: "stopping" }
    link.stop = stop
    refresh()
    const live = () => current === g && app.runtime.current === g.rpc && link.stop === stop &&
      uniqueTurn(g, threadId) === turnId
    const uncertain = () => {
      if (live()) {
        stop.state = "unknown"
        refresh()
      }
      return new HistoryError(503, "Agent stop uncertain. Check current activity.")
    }
    // A caller timeout does not cancel stdio. Keep the claim until the call settles.
    const dispatch = async () => {
      try {
        await g.rpc.call("turn/interrupt", { threadId, turnId })
      } catch {
        const error = uncertain()
        if (live()) void reconcileStop(g, threadId, link, stop)
        throw error
      }
      if (live() && stop.state === "unknown") {
        stop.state = "stopping"
        refresh()
      }
    }
    const deadline = Promise.withResolvers<void>()
    const timer = setTimeout(() => deadline.reject(uncertain()), 3000)
    try {
      await Promise.race([dispatch(), deadline.promise])
    } finally { clearTimeout(timer) }
  }

  function activity() {
    const g = current
    if (!g || g.rpc !== app.runtime.current) return []
    const waiting = new Set(app.requests?.pending().map(p => p.source?.agentToken))
    const groups = new Map<string, Activity>()
    for (const { origin, turnToken } of g.verified.values()) {
      const details = source(g.rpc, origin)
      if (!details) continue
      const { target } = origin
      const parent = g.roots.get(target.threadId)?.status ?? "unknown"
      const group: Activity = groups.get(target.threadId) ?? { target, parent, agents: [] }
      const stop = g.links.get(origin.threadId)?.stop
      group.agents.push({ ...details, turnToken, role: origin.role,
        state: stop?.turnId === origin.turnId ? stop.state : waiting.has(details.agentToken) ? "waiting" : "working" })
      groups.set(target.threadId, group)
    }
    return [...groups.values()]
  }

  function refresh() {
    const g = current
    if (!g || g.rpc !== app.runtime.current) return
    for (const [id, { origin }] of g.verified) if (!source(g.rpc, origin)) g.verified.delete(id)
    const next = new Map(activity().map(value => [value.target.threadId, value]))
    for (const [id, value] of g.published) {
      if (!next.has(id)) app.live.publish({ type: "activity", value: { ...value, agents: [] } })
    }
    for (const [id, value] of next) {
      if (JSON.stringify(value) !== JSON.stringify(g.published.get(id))) app.live.publish({ type: "activity", value })
    }
    g.published = next
  }

  function busy(projectId: string, threadId?: string) {
    const g = current
    if (!g || g.rpc !== app.runtime.current) return false
    // A complete spawn chain reserves its project before the background scan
    // starts and throughout bounded verification. Only verified workers get controls.
    const checking = new Set(g.waiting.values())
    for (const [id, link] of g.links) {
      const active = uniqueTurn(g, id)
      if (!active || (link.checked === active && !checking.has(id) && !g.verified.has(id))) continue
      const target = chain(g, id)?.owner.target
      if (target?.projectId === projectId && (threadId === undefined || target.threadId === threadId)) return true
    }
    return false
  }

  return { root, observe, terminal, stopAgent, verify, source, fileSummary, activeTurn, activity, refresh, finishRoot, busy, projects }
}
