import { samplingAvailable } from "./codex/sampling.js"
import { createUsageCache } from "./usage-cache.js"
import type { NameState } from "../shared/names.js"
import { createHmac, randomBytes, randomUUID } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import type { FastifyInstance } from "fastify"
import { WebSocket, WebSocketServer } from "ws"
import { z } from "zod"
import { turnSchema, type Send, type Target } from "../shared/api.js"
import type { dismissSchema } from "../shared/notices.js"
import {
  applyEnvelope, overlayTurn, sameTarget, siblingWarning, snapshotSchema, unreadTurnId,
  type Change, type Cue, type Envelope, type LiveSummary, type LiveTurn, type Snapshot,
} from "../shared/events.js"
import { HistoryError, normalizedItem, patchUpdated } from "./codex/history.js"

const id = z.string().min(1)
const context = z.object({ threadId: id, turnId: id })
const nativeTurn = z.object({
  id, status: turnSchema.shape.state.optional(), items: z.array(normalizedItem).default([]),
  error: z.object({ message: z.string() }).nullish(),
})
const itemEvent = context.extend({ item: normalizedItem })
const turnEvent = context.omit({ turnId: true }).extend({ turn: nativeTurn })
const deltaEvent = context.extend({ itemId: id, delta: z.string() })
const toolProgress = context.extend({ itemId: id, message: z.string() })
const failure = context.extend({ error: z.object({ message: z.string() }), willRetry: z.boolean() })
const streams = new Map([
  ["item/agentMessage/delta", "agentMessage"], ["item/plan/delta", "plan"],
  ["item/reasoning/summaryTextDelta", "reasoning"],
  ["item/commandExecution/outputDelta", "commandExecution"], ["item/fileChange/outputDelta", "fileChange"],
])

function sockets(app: FastifyInstance, origin: string) {
  const server = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false })
  const clients = new Map<WebSocket, string>()
  app.server.on("upgrade", (req, stream, head) => {
    const reject = (status: string) => stream.end("HTTP/1.1 " + status + "\r\nConnection: close\r\n\r\n")
    stream.on("error", () => stream.destroy())
    if (req.url !== "/api/live") return reject("404 Not Found")
    if (req.headers.origin !== origin) return reject("403 Forbidden")
    let session
    try { session = app.auth.authenticate(req) } catch { return reject("503 Service Unavailable") }
    if (!session) return reject("401 Unauthorized")
    server.handleUpgrade(req, stream, head, ws => {
      clients.set(ws, session.id)
      ws.on("message", () => ws.terminate())
      ws.on("error", () => ws.terminate())
      ws.on("close", () => clients.delete(ws))
    })
  })
  app.addHook("preClose", async () => {
    for (const ws of clients.keys()) ws.terminate()
    server.close()
  })

  return (data?: string, bytes = 0) => {
    for (const [ws, session] of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue
      try {
        if (!app.auth.valid(session) || ws.bufferedAmount + bytes > 2 * 1024 * 1024) ws.terminate()
        else if (data) ws.send(data)
      } catch {
        ws.terminate()
      }
    }
  }
}

export function createLive(app: FastifyInstance, db: DatabaseSync, origin: string) {
  const broadcast = sockets(app, origin)
  const completion = db.prepare(`INSERT INTO completions VALUES (?, ?, ?, 1)
    ON CONFLICT(projectId, threadId) DO UPDATE SET turnId = excluded.turnId, unread = 1
    WHERE turnId <> excluded.turnId`)
  const markers = db.prepare("SELECT projectId, threadId, turnId FROM completions WHERE unread = 1")
  const acknowledge = db.prepare("UPDATE completions SET unread = 0 WHERE projectId = ? AND threadId = ? AND turnId = ?")
  let state: Snapshot = {
    preferences: app.preferences.get(), titlesAvailable: false,
    generation: randomUUID(), seq: 0, target: null, projects: [], summaries: [], unread: [], next: {},
    turns: { items: [], next: null }, partials: [], pending: [], activity: [], notices: [], runtime: app.runtime.status, warning: null,
  }
  const buffer: { event: Envelope; bytes: number }[] = []
  let buffered = 0
  const usage = createUsageCache(app, Date.now)

  // Only the browser keeps a full sidebar. The server caches summaries solely
  // for work that still has a partial, including the bounded indexing backlog.
  function retain(partials: Snapshot["partials"]) {
    const summaries = state.summaries.filter(s => partials.some(p => sameTarget(p, s)))
    state = { ...state, summaries, partials }
  }

  function emit(change: Change) {
    const event = { generation: state.generation, seq: state.seq + 1, change }
    state = applyEnvelope(state, event)
    if (state.summaries.length > state.partials.length) retain(state.partials)
    const data = JSON.stringify(event)
    const bytes = Buffer.byteLength(data)
    buffer.push({ event, bytes })
    buffered += bytes
    while (buffer.length > 512 || buffered > 4 * 1024 * 1024) buffered -= buffer.shift()!.bytes
    broadcast(data, bytes)
  }

  function sync() {
    const runtime = { ...app.runtime.status, generation: app.runtime.current?.generation ?? null }
    if (runtime.generation && runtime.generation !== state.generation) {
      state = { ...state, generation: runtime.generation, seq: 0, pending: [], activity: [] }
      buffer.length = 0
      buffered = 0
    }
    const titlesAvailable = samplingAvailable(app.runtime.current)
    if (runtime.generation !== state.runtime.generation || runtime.message !== state.runtime.message ||
        titlesAvailable !== state.titlesAvailable) {
      emit({ type: "runtime", runtime, titlesAvailable })
    }
  }

  const aliasKey = randomBytes(32)
  const recent = new Set<string>()
  // Rechecking a suspended callback replaces the browser token and source,
  // but keeps the original normalized offer's scope object.
  const offered = new WeakMap<object, string>()
  function aliasFor({ projectId, threadId }: Target) {
    return createHmac("sha256", aliasKey).update(JSON.stringify([state.generation, projectId, threadId])).digest("base64url")
  }
  function cue(kind: Cue["kind"], owner: Target | null, occurrence: unknown, cueId = randomUUID()) {
    sync()
    const target = owner && { projectId: owner.projectId, threadId: owner.threadId }
    const key = JSON.stringify([state.generation, target, occurrence])
    if (recent.has(key)) return
    if (recent.size >= 1024) recent.delete(recent.values().next().value!)
    recent.add(key)
    const alias = target && aliasFor(target)
    emit({ type: "cue", value: { id: cueId, kind, target, alias } })
  }

  function publish(change: Change) {
    sync()
    if (change.type === "usage" && state.usage && state.usage.epoch !== change.value.epoch) {
      buffer.length = 0
      buffered = 0
    }
    if (change.type === "turn" && change.turn.state === "completed") {
      completion.run(change.target.projectId, change.target.threadId, change.turn.id)
    }
    if (change.type === "resolved" || change.type === "suspended") {
      const { token } = change.key
      const request = state.pending.find(p => p.token === token)
      // During revalidation the former key survives in admission, outside the snapshot.
      const cueId = offered.get(request?.scope ?? change.key)
      if (change.type === "resolved") change = { ...change, cueId }
      else if (cueId) offered.set(change.key, cueId)
    }
    emit(change)
    if (change.type === "pending" && !offered.has(change.pending.scope)) {
      const cueId = randomUUID()
      offered.set(change.pending.scope, cueId)
      cue("attention", change.pending, ["request", change.pending.token], cueId)
    } else if (change.type === "unsupported") {
      cue("attention", change.notice.target, ["warning", change.notice.id])
    }
  }
  function read(target: Target, turnId: string) {
    if (!acknowledge.run(target.projectId, target.threadId, turnId).changes) {
      throw new HistoryError(409, "Result changed. Refresh the conversation.")
    }
    publish({ type: "read", target, turnId })
  }

  function dismiss({ id, target }: z.infer<typeof dismissSchema>): void {
    const notice = state.notices.find(n => n.id === id)
    if (!notice || (target ? !sameTarget(notice.target, target) : notice.target !== null) ||
      (target && !app.projects.list().some(p => p.id === target.projectId))) {
      throw new HistoryError(409, "Warning changed. Refresh the conversation.")
    }
    if (!notice.dismissed) publish({ type: "noticeDismissed", id })
  }

  function checkProjects(projects: Snapshot["projects"]) {
    app.agents.projects(new Set(projects.filter(p => p.available).map(p => p.id)))
  }

  const timer = setInterval(() => {
    sync()
    if (state.activity?.length) checkProjects(app.projects.list())
    broadcast()
  }, 1000).unref()
  app.addHook("preClose", async () => { clearInterval(timer) })
  app.addHook("onSend", async (req, reply, payload) => {
    if (req.method !== "GET" && reply.statusCode < 300 &&
      /^\/api\/projects(?:\/:id(?:\/reconnect)?)?$/.test(req.routeOptions.url ?? "")) {
      publish({ type: "projects", projects: app.projects.list() })
    }
    return payload
  })

  function progress(target: Target, native: z.infer<typeof nativeTurn>, finished: boolean) {
    const { id, items, status, error } = native
    const turn: LiveTurn = { id, items, state: status ?? (finished ? "completed" : "inProgress") }
    if (finished && turn.state === "inProgress") turn.state = "completed"
    if (error) turn.error = error.message
    publish({ type: "turn", target, turn, updatedAt: Date.now() })
    if (turn.state === "completed" || turn.state === "failed") {
      cue(turn.state === "completed" ? "done" : "attention", target, ["turn", id])
    }
  }

  // A fast turn can finish before the start response, or start with no notification.
  function accepted(target: Target, result: unknown, input: Send) {
    const native = z.object({ turn: nativeTurn }).safeParse(result).data?.turn
    if (!native) return
    const previous = state.partials.find(p => sameTarget(p, target) && p.turn.id === native.id)
    if (![...(previous?.turn.items ?? []), ...native.items].some(i => i.type === "userMessage")) {
      native.items.unshift({ type: "userMessage", id: input.opId, clientId: input.opId, text: input.text,
        images: input.images?.map(() => null) })
    }
    progress(target, native, false)
  }

  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") {
      if (state.generation !== rpc.generation) return
      for (const { projectId, threadId, turn } of state.partials) {
        if (turn.state === "inProgress") emit({ type: "turn", target: { projectId, threadId },
          turn: { id: turn.id, state: "unknown", items: [] }, updatedAt: Date.now() })
      }
      sync()
      return
    }
    if (frame.kind !== "notification" || rpc !== app.runtime.current) return
    const { method, params } = frame
    if (method === "account/updated") sync()
    const threadId = z.object({ threadId: id }).safeParse(params).data?.threadId
    const target = threadId && app.turns.target(threadId)
    if (!target) {
      // Observe before the agent registry retires the verified active turn.
      if (threadId && method === "turn/completed") {
        const worker = app.agents.terminal(rpc, params)
        if (worker) cue(worker.kind, worker.target, ["worker", worker.turnToken])
      }
      return
    }
    const active = app.turns.active(threadId)
    if (method === "turn/started" || method === "turn/completed") {
      const turn = turnEvent.safeParse(params).data?.turn
      if (turn && (!active || active === turn.id)) progress(target, turn, method === "turn/completed")
      return
    }
    const turnId = context.safeParse(params).data?.turnId
    if (!turnId || (active && active !== turnId)) return
    if (method === "item/started" || method === "item/completed" || method === "item/fileChange/patchUpdated") {
      const item = method === "item/fileChange/patchUpdated" ? patchUpdated.safeParse(params).data
        : itemEvent.safeParse(params).data?.item
      if (item) publish({ type: "item", target, turnId, item })
      return
    }
    if (method === "error") {
      const event = failure.safeParse(params).data
      if (event) publish({ type: "item", target, turnId, item: { id: "error:" + turnId,
        type: "error", text: event.error.message, status: event.willRetry ? "retrying" : "failed" } })
      return
    }
    if (method === "item/mcpToolCall/progress") {
      const event = toolProgress.safeParse(params).data
      if (event) publish({ type: "item", target, turnId, item: { id: event.itemId,
        type: "mcpToolCall", text: "", output: event.message } })
      return
    }
    const kind = streams.get(method)
    const data = kind && deltaEvent.safeParse(params).data
    if (!kind || !data) return
    const { itemId, delta } = data
    const field = method.endsWith("/outputDelta") ? "output" : "text"
    const partial = state.partials.find(p => sameTarget(p, target) && p.turn.id === turnId)
    const offset = partial?.turn.items.find(i => i.id === itemId)?.[field]?.length ?? 0
    publish({ type: "delta", target, turnId, itemId, kind, field, offset, delta })
  })

  async function selectedHistory(target: Target | undefined, online: boolean, onName: (value: NameState) => void) {
    const empty = { items: [], next: null }
    if (!target) return empty
    await app.projects.requireProject(target.projectId)
    if (!online) {
      if (state.partials.some(p => sameTarget(p, target))) return empty
      throw new HistoryError(503, "Codex is offline. Retry when connected.", true)
    }
    try {
      return await app.history.read(target, undefined, onName)
    } catch (error) {
      // The first user message can arrive before its rollout enters the native list.
      if (!(error instanceof HistoryError) || error.statusCode !== 404 ||
        app.turns.target(target.threadId)?.projectId !== target.projectId || !app.turns.active(target.threadId)) throw error
      await app.history.checkStarted(target)
      return empty
    }
  }

  async function snapshot(target?: Target): Promise<Snapshot> {
    for (;;) {
      sync()
      const projects = app.projects.list()
      checkProjects(projects)
      const start = state
      const available = projects.filter(p => p.available)
      const online = !!app.runtime.current
      try {
        let selectedName: NameState | undefined
        const [pages, history] = await Promise.all([
          Promise.all(online ? available.map(p => app.history.list(p.id, "")) : []),
          selectedHistory(target, online, value => { selectedName = value }),
        ])
        sync()
        if (start.generation !== state.generation || state.seq - start.seq > buffer.length) continue
        // A crash can happen after Codex saved the terminal outcome but before it notified us.
        const lost = target && state.partials.find(p => sameTarget(p, target) && p.turn.state === "unknown")
        const recovered = lost && history.items.find(t => t.id === lost.turn.id && t.state !== "inProgress")
        if (target && recovered) {
          publish({ type: "turn", target, turn: { ...recovered, items: [] }, updatedAt: Date.now() })
          if (state.seq - start.seq > buffer.length) continue
        }
        const next = Object.fromEntries(pages.map((page, i) => [available[i].id, page.next]))
        const summaries: LiveSummary[] = pages.flatMap(page => page.items.map(s => ({ ...s, unread: false })))
        const retired = new Set<Snapshot["partials"][number]>()
        const partials: Snapshot["partials"] = []
        let items: LiveTurn[] = history.items
        for (const live of start.summaries) {
          const partial = start.partials.find(p => sameTarget(p, live))
          if (!partial || !projects.some(p => p.id === live.projectId)) continue
          const index = summaries.findIndex(s => sameTarget(s, live))
          const native = summaries[index]
          const selected = target && sameTarget(target, live)
          let includeRow = true
          if (partial.turn.state !== "inProgress" && partial.turn.state !== "unknown") {
            includeRow = !!native || (online && !next[live.projectId])
            // Native summaries have second precision. A tie cannot establish
            // that a cached completion is newer than subsequent CLI activity.
            const nativeCurrent = native && native.updatedAt >= Math.floor(live.updatedAt / 1000) * 1000
            if (!selected && (nativeCurrent || !includeRow)) {
              // A different thread's timestamp says nothing about whether
              // this completion has reached native history.
              if (native && native.updatedAt > live.updatedAt) retired.add(partial)
              continue
            }
            if (selected) {
              const first = history.items[0]
              const stillRunning = first?.id === partial.turn.id && first.state === "inProgress"
              const indexed = history.items.some(t => t.id === partial.turn.id)
              const staleIndex = !history.next && !indexed && (!first || (native && !nativeCurrent))
              if (!stillRunning && !staleIndex) {
                // A missing ID on a paginated read is ambiguous. Keep the
                // bounded partial hidden until this thread confirms handoff.
                if (indexed || (native && native.updatedAt > live.updatedAt)) retired.add(partial)
                continue
              }
            }
          }
          partials.push(partial)
          if (selected) items = overlayTurn(items, partial.turn)
          if (!includeRow) continue
          if (index < 0) summaries.push(live)
          else summaries[index] = { ...live, title: native.title }
        }
        // Retire by identity so an interleaved start on the same thread survives.
        if (retired.size) retain(state.partials.filter(p => !retired.has(p)))
        let result: Snapshot = {
          ...start, projects, selectedName, summaries, target: target ?? null, turns: { items, next: history.next },
          next, partials,
          warning: siblingWarning(summaries, target ?? null),
        }
        for (const { event } of buffer) {
          if (event.seq > start.seq) result = applyEnvelope(result, event)
        }
        result.usage = usage.current()
        if (result.target) {
          result.reviewer = app.turns.reviewer(result.target)
          result.selectedAlias = aliasFor(result.target)
        }
        result.unread = snapshotSchema.shape.unread.parse(markers.all())
        result.summaries = result.summaries.map(summary => {
          const marker = unreadTurnId(result, summary)
          return { ...summary, unread: !!marker, unreadTurnId: marker }
        })
        return snapshotSchema.parse(result)
      } catch (error) {
        sync()
        if (start.generation !== state.generation || online !== !!app.runtime.current) continue
        throw error
      }
    }
  }

  return { publish, snapshot, read, accepted, dismiss, usage }
}
