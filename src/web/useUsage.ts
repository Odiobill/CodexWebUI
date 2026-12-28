import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react"
import { dueResets, usageView, type UsageReason, type UsageView } from "../shared/usage"
import { request } from "./client"
import type { Workspace } from "./workspace"

export type UsageController = {
  view: UsageView
  now: number
  online: boolean
  resetting?: boolean
  refreshing: boolean
  refresh(reason: UsageReason): Promise<void>
}

function later(a: UsageView, b?: UsageView) {
  return !b || a.epoch > b.epoch || (a.epoch === b.epoch && a.sequence > b.sequence)
}

export function useUsage({ snapshot, connection }: Workspace): UsageController {
  const generation = snapshot?.runtime.generation
  const online = connection === "connected" && !!generation
  const live = snapshot?.usage
  const [http, setHttp] = useState<{ generation: string; value: UsageView }>()
  const [failure, setFailure] = useState<string>()
  const [resetting, setResetting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  const [clock, setClock] = useState(Date.now)
  const last = useRef(0)
  const checked = useRef(new Set<string>())
  const selected = http && http.generation === generation && later(http.value, live) ? http.value : live
  const view: UsageView = selected ?? { epoch: 0, sequence: 0, usage: null, status: online ? "loading" : "unavailable",
    serverTime: clock, retryAt: null }
  const epoch = view.epoch
  const version = JSON.stringify([generation, epoch, view.sequence])
  const latest = useRef(version)
  useLayoutEffect(() => { latest.current = version }, [version])
  const now = Math.max(clock, view.serverTime)
  const active = useRef<AbortController | null>(null)
  const refresh = useCallback(async (reason: UsageReason) => {
    if (!online || !generation || document.hidden) return
    const handle = new AbortController()
    active.current?.abort()
    active.current = handle
    const started = latest.current
    setRefreshing(true)
    setResetting(reason === "reset")
    try {
      const value = usageView.parse(await request("/api/usage", { method: "POST", body: JSON.stringify({ reason }),
        signal: AbortSignal.any([handle.signal, AbortSignal.timeout(15000)]) }))
      if (handle.signal.aborted || value.epoch < epoch) return
      setHttp(old => old?.generation === generation && later(old.value, value) ? old : { generation, value })
      setFailure(undefined)
    } catch {
      if (!handle.signal.aborted) setFailure(started)
    } finally {
      if (active.current === handle) { active.current = null; setRefreshing(false); setResetting(false) }
    }
  }, [online, generation, epoch])

  useEffect(() => {
    checked.current.clear()
    setFailure(undefined)
    return () => { active.current?.abort() }
  }, [generation, epoch])
  useEffect(() => {
    function visibility() { setVisible(!document.hidden); setClock(Date.now()) }
    document.addEventListener("visibilitychange", visibility)
    return () => document.removeEventListener("visibilitychange", visibility)
  }, [])
  useEffect(() => {
    if (!online || !visible) return
    setClock(Date.now())
    const timer = window.setInterval(() => setClock(Date.now()), 10000)
    const periodic = window.setInterval(() => { void refresh("periodic") }, 300000)
    return () => { clearInterval(timer); clearInterval(periodic) }
  }, [online, visible, refresh])

  const readAt = view.usage?.readAt
  useEffect(() => {
    if (!online || !visible) return
    if (readAt == null || Date.now() - readAt >= 60000) {
      void refresh(last.current ? "foreground" : "connect")
    }
    last.current = Date.now()
    // Connection transitions and identity cutovers trigger a read. Read results never trigger themselves.
  }, [online, visible, generation, epoch, refresh])
  useEffect(() => {
    if (!online || !visible) return
    const due = dueResets(view.usage, now)
    if (due.some(key => !checked.current.has(key))) void refresh("reset")
    checked.current = new Set(due)
  }, [online, visible, view.usage, now, refresh])
  if (connection === "offline" || !generation) {
    return { view: { ...view, status: "unavailable", usage: null }, now, refresh, refreshing: false, online }
  }
  const meters = view.usage?.meters.filter(m => now - m.observedAt < 1800000)
  const usage = meters?.length && view.usage ? { ...view.usage, meters } : null
  return { view: { ...view, usage, status: failure === version || (!usage && view.usage) ? "failed" : view.status },
    now, refresh, refreshing, resetting, online }
}
