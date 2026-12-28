import { useEffect, useRef, useState } from "react"
import type { Page, Summary, Target, Turn } from "../shared/api"
import {
  applyEnvelope, envelopeSchema, sameTarget, siblingWarning, snapshotSchema, unreadTurnId,
  type Cue, type Decision, type Envelope, type RequestKey, type Snapshot,
} from "../shared/events"
import { ApiError, message, request } from "./client"

export function answerRequest(key: RequestKey, decision: Decision, agentToken?: string) {
  return request<void>("/api/answers", { method: "POST", body: JSON.stringify({ key, decision, agentToken }) })
}

class Gap extends Error {}

export function merge(snapshot: Snapshot, events: Envelope[]): Snapshot {
  for (const event of events) {
    if (snapshot.generation !== event.generation || event.seq > snapshot.seq + 1) throw new Gap()
    if (event.seq > snapshot.seq) snapshot = applyEnvelope(snapshot, event)
  }
  return snapshot
}

export function search(projectId: string, q: string, cursor?: string, signal?: AbortSignal) {
  return request<Page<Summary>>(`/api/projects/${encodeURIComponent(projectId)}/threads/search`, {
    method: "POST", body: JSON.stringify({ q, cursor }), signal,
  })
}

type State = {
  nameEpoch?: number
  snapshot?: Snapshot
  connection: "connecting" | "connected" | "offline"
  stale?: boolean
  invalid?: Target
  historyError?: string
  error?: string
}

export type Workspace = State & {
  refresh(): void
  loadThreads(projectId: string): Promise<void>
  loadTurns(): Promise<void>
}

// One subscription survives selection changes. Only the current snapshot request
// can publish data, and its watermark covers all events received before it began.
export function subscribe(render: (state: State) => void, live?: (cue: Cue) => void, cancel?: (id: string) => void) {
  let socket: WebSocket | undefined
  let target: Target | undefined
  let state: State = { connection: "connecting" }
  let active: AbortController | undefined
  let buffer: Envelope[] | undefined
  let timer: number | undefined
  let nameEpoch = 0
  const resetPages = new Set<string>()
  let attempts = 0
  let stopped = false

  function update(next: State) {
    state = next
    if (!stopped) render(state)
  }

  function disconnected(error?: string) {
    active?.abort()
    const old = socket
    socket = undefined
    old?.close()
    if (stopped) return
    update({ snapshot: state.snapshot, connection: "offline", stale: !!state.snapshot, error })
    window.clearTimeout(timer)
    const delay = Math.min(30000, 500 * 2 ** Math.min(attempts++, 6)) * (0.75 + Math.random() / 4)
    timer = window.setTimeout(connect, delay)
  }

  async function refresh() {
    if (stopped) return
    if (!socket) { connect(); return }
    if (socket.readyState !== 1) return
    active?.abort()
    const { signal } = active = new AbortController()
    const selected = target
    buffer = []
    update({ connection: "connecting", snapshot: state.snapshot, stale: state.stale })
    try {
      let invalid: Target | undefined
      let historyError: string | undefined
      let fresh: Snapshot
      try {
        const query = selected ? "?" + new URLSearchParams({
          projectId: selected.projectId, threadId: selected.threadId,
        }) : ""
        fresh = snapshotSchema.parse(await request("/api/snapshot" + query, { signal }))
      } catch (e) {
        if (signal.aborted || !selected || !(e instanceof ApiError) || ![404, 409, 503].includes(e.status)) throw e
        // A missing target must not hide the chooser. A runtime outage must
        // not discard a good link or the last readable conversation.
        if (e.status !== 503) invalid = selected
        fresh = snapshotSchema.parse(await request("/api/snapshot", { signal }))
        if (!invalid && fresh.runtime.generation) {
          historyError = message(e)
        } else if (!invalid) {
          const previous = state.snapshot
          if (previous && sameTarget(previous.target, selected) && fresh.projects.some(p => p.id === selected.projectId)) {
            fresh = { ...fresh, target: selected, turns: previous.turns }
          }
        }
      }
      if (signal.aborted) return
      const snapshot = merge(fresh, buffer)
      attempts = 0
      if (fresh.target && !snapshot.target) invalid = fresh.target
      resetPages.clear()
      for (const event of buffer) {
        if (event.change.type === "name" && event.seq > fresh.seq) resetPages.add(event.change.value.projectId)
      }
      buffer = undefined
      update({ nameEpoch: ++nameEpoch, connection: "connected", snapshot, invalid, historyError })
    } catch (e) {
      if (signal.aborted) return
      if (e instanceof Gap) void refresh()
      else disconnected(message(e))
    }
  }

  function connect() {
    if (socket || stopped) return
    window.clearTimeout(timer)
    const url = new URL("/api/live", location.href)
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
    const ws = socket = new WebSocket(url.href)
    ws.onopen = () => { if (socket === ws) void refresh() }
    ws.onclose = () => {
      if (socket !== ws) return
      disconnected()
      // Browsers hide the status of a rejected upgrade. Check for revocation
      // over HTTP even when the next socket can no longer authenticate.
      void request("/api/session").catch(() => undefined)
    }
    ws.onmessage = event => {
      if (socket !== ws) return
      try {
        const frame = envelopeSchema.parse(JSON.parse(event.data))
        // Resolution can invalidate a pending election even during a refresh.
        if (frame.change.type === "resolved" && frame.change.cueId) cancel?.(frame.change.cueId)
        if (frame.change.type === "resyncNames") { void refresh(); return }
        if (buffer) {
          if (buffer.length >= 512) void refresh()
          else buffer.push(frame)
          return
        }
        if (!state.snapshot) return
        const snapshot = merge(state.snapshot, [frame])
        const invalid = state.snapshot.target && !snapshot.target ? state.snapshot.target : state.invalid
        if (frame.change.type === "name" && snapshot !== state.snapshot) {
          nameEpoch++
          resetPages.add(frame.change.value.projectId)
        }
        const cue = frame.change.type === "cue" && snapshot !== state.snapshot ? frame.change.value : null
        update({ ...state, nameEpoch, snapshot, invalid })
        if (cue) live?.(cue)
      } catch { void refresh() }
    }
  }

  async function loadThreads(projectId: string) {
    const cursor = state.snapshot?.next[projectId]
    const signal = active?.signal
    if (!cursor || state.connection !== "connected") return
    const epoch = nameEpoch
    const reset = resetPages.has(projectId)
    const page = await search(projectId, "", reset ? undefined : cursor, signal).catch(error => {
      if (!signal?.aborted && epoch === nameEpoch) throw error
    })
    if (!page || epoch !== nameEpoch) return
    const current = state.snapshot
    if (signal?.aborted || !current || current.next[projectId] !== cursor) return
    resetPages.delete(projectId)
    const older = page.items.filter(row => !current.summaries.some(s => sameTarget(s, row)))
    const summaries = [...current.summaries, ...older.map(row => {
      const marker = unreadTurnId(current, row)
      return { ...row, unread: !!marker, unreadTurnId: marker }
    })]
    update({ ...state, snapshot: { ...current, summaries, warning: siblingWarning(summaries, current.target),
      next: { ...current.next, [projectId]: page.next } } })
  }

  async function loadTurns() {
    const cursor = state.snapshot?.turns.next
    const selected = state.snapshot?.target
    const signal = active?.signal
    if (!cursor || !selected || state.connection !== "connected") return
    const path = `/api/projects/${encodeURIComponent(selected.projectId)}/threads/${encodeURIComponent(selected.threadId)}`
    const page = await request<Page<Turn>>(path + "?" + new URLSearchParams({ cursor }), { signal })
    const current = state.snapshot
    if (signal?.aborted || !current || current.turns.next !== cursor || !sameTarget(current.target, selected)) return
    const items = [...current.turns.items, ...page.items.filter(t => !current.turns.items.some(item => item.id === t.id))]
    update({ ...state, snapshot: { ...current, turns: { items, next: page.next } } })
  }

  const offline = () => disconnected()
  const foreground = () => { if (!document.hidden) void refresh() }
  // Moving focus between a sandboxed preview and its own controls is not
  // a tab foreground transition. A visibility change still revalidates the session.
  let insideFrame = false
  const blur = () => { insideFrame = document.activeElement?.matches(".preview-card iframe") ?? false }
  const focus = () => {
    if (!insideFrame) void refresh()
    insideFrame = false
  }
  window.addEventListener("blur", blur)
  window.addEventListener("offline", offline)
  window.addEventListener("online", refresh)
  window.addEventListener("focus", focus)
  document.addEventListener("visibilitychange", foreground)
  return {
    select(next?: Target) { target = next; void refresh() },
    refresh, loadThreads, loadTurns,
    close() {
      stopped = true
      window.clearTimeout(timer)
      disconnected()
      window.removeEventListener("offline", offline)
      window.removeEventListener("online", refresh)
      window.removeEventListener("blur", blur)
      window.removeEventListener("focus", focus)
      document.removeEventListener("visibilitychange", foreground)
    },
  }
}

export function useWorkspace(target?: Target, live?: (cue: Cue) => void, cancel?: (id: string) => void): Workspace {
  const [state, setState] = useState<State>({ connection: "connecting" })
  const stream = useRef<ReturnType<typeof subscribe>>(undefined)
  useEffect(() => {
    const current = stream.current = subscribe(setState, live, cancel)
    return current.close
  }, [])
  useEffect(() => stream.current?.select(target), [target?.projectId, target?.threadId])
  return {
    ...state,
    refresh: () => { void stream.current?.refresh() },
    loadThreads: async projectId => stream.current?.loadThreads(projectId),
    loadTurns: async () => stream.current?.loadTurns(),
  }
}
