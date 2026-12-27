import { createContext, useContext, useRef, useState, type ReactNode } from "react"
import { TriangleAlert } from "lucide-react"
import { noticeText, type Notice } from "../shared/notices"
import { request } from "./client"
import type { Workspace } from "./workspace"

const label = "Approval unavailable"
const detailId = (notice: Notice) => "approval-warning-" + notice.id

export function WarningMark({ active }: { active: boolean }) {
  return active ? <span className="warning-mark" role="img" aria-label={label} title={label}>
    <TriangleAlert size={16} />
  </span> : null
}

// Keep pending dismissals across navigation and moves from the fallback into a turn.
const useSending = () => useState<string[]>([])
const Dismissals = createContext<ReturnType<typeof useSending> | null>(null)

export function WarningScope({ children }: { children: ReactNode }) {
  const sending = useSending()
  return <Dismissals.Provider value={sending}>{children}</Dismissals.Provider>
}

export function WarningDetail({ notice, workspace }: { notice: Notice; workspace: Workspace }) {
  const local = useSending()
  const inFlight = useRef<string>(undefined)
  const [sending, setSending] = useContext(Dismissals) ?? local
  const { id, target } = notice
  const disabled = workspace.connection !== "connected" || sending.includes(id)

  async function dismiss() {
    if (disabled || inFlight.current === id) return
    inFlight.current = id
    // Keep an acknowledged POST locked until the sequenced update arrives.
    const outstanding = workspace.snapshot?.notices.filter(n => !n.dismissed) ?? []
    setSending(ids => [...ids.filter(key => outstanding.some(n => n.id === key)), id])
    try {
      await request("/api/notices/dismiss", { method: "POST", body: JSON.stringify({ id, target }) })
    } catch {
      workspace.refresh()
      setSending(ids => ids.filter(key => key !== id))
    } finally { inFlight.current = undefined }
  }

  return <div id={detailId(notice)} tabIndex={-1} className="warning-detail" data-dismissed={notice.dismissed}>
    <p>{noticeText(notice)}</p>
    {!notice.dismissed && <button type="button" disabled={disabled} onClick={dismiss}>Dismiss warning</button>}
  </div>
}

export function WarningBanner({ notices, workspace }: { notices: Notice[]; workspace: Workspace }) {
  const active = notices.filter(n => !n.dismissed)
  const first = active[0]
  if (!first) return null
  const count = active.reduce((sum, n) => sum + n.count, 0)
  function jump() {
    const detail = document.getElementById(detailId(first))
    detail?.focus({ preventScroll: true })
    detail?.scrollIntoView?.({ block: "center" })
  }
  return <div className="warning-banner">
    <div className="row">
      <TriangleAlert size={16} />
      <strong className="fill" role="status">{label}{count > 1 && " (" + count + ")"}</strong>
      {first.target && <button type="button" aria-controls={detailId(first)} onClick={jump}>See details</button>}
    </div>
    {!first.target && <WarningDetail key={first.id} notice={first} workspace={workspace} />}
  </div>
}
