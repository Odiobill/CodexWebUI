import { useEffect, useRef, useState } from "react"
import {
  CircleAlert, Ellipsis, Folder, FolderOpen, FolderPlus, LoaderCircle, LogOut, Menu, MessageCircleQuestionMark,
  PanelLeft, Search, Server, SquarePen, Settings as Gear, X,
} from "lucide-react"
import type { Project, Summary, Target } from "../shared/api"
import { sameTarget, type LiveSummary, type Snapshot } from "../shared/events"
import type { Notice } from "../shared/notices"
import { WarningMark } from "./ApprovalWarnings"
import { message } from "./client"
import { Modal } from "./ProjectDialog"
import { UsageWidget } from "./Usage"
import type { UsageController } from "./useUsage"
import { search, type Workspace } from "./workspace"

export function Logo() {
  return <span className="logo" aria-hidden="true">
    <svg width="73%" height="73%" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 3H8L2.8 12 8 21h7l5.8-9-3-5" /><path d="m9.5 8.6 3.6 3.4-3.6 3.4" />
    </svg>
  </span>
}

// A worker can wait after its parent finishes or falls outside the current page.
// Keep this projection separate from the parent's persisted outcome and unread flag.
export function navigationRows(snapshot?: Snapshot) {
  if (!snapshot) return []
  const rows = [...snapshot.summaries]
  for (const p of snapshot.pending) {
    if (p.generation !== snapshot.runtime.generation) continue
    const index = rows.findIndex(row => sameTarget(row, p))
    if (index >= 0) rows[index] = { ...rows[index], state: "waiting" }
    else rows.push({ projectId: p.projectId, threadId: p.threadId, title: "", state: "waiting", updatedAt: 0, unread: false })
  }
  return rows
}

function attention(rows: LiveSummary[], unread = false) {
  if (rows.some(s => s.state === "waiting")) return "Waiting for input"
  const issue = rows.find(s => ["failed", "interrupted", "systemError", "unknown"].includes(s.state))
  if (issue) return issue.state === "interrupted" ? "Interrupted" : issue.state === "unknown" ? "Outcome unknown" : "Failed"
  if (unread || rows.some(s => s.unread)) return "Unread result"
  if (rows.some(s => s.state === "active")) return "Working"
}

function Attention({ status }: { status: ReturnType<typeof attention> }) {
  if (!status) return null
  if (status === "Unread result") return <span role="img" aria-label={status} className="dot unread" />
  return <span role="img" aria-label={status}>
    {status === "Waiting for input" ? <MessageCircleQuestionMark size={16} className="waiting" />
      : status === "Working" ? <LoaderCircle size={15} className="working" /> : <CircleAlert size={15} className="failed" />}
  </span>
}

function age(time: number) {
  const minutes = Math.floor((Date.now() - time) / 60000)
  if (minutes < 1) return "now"
  if (minutes < 60) return minutes + "m"
  return minutes < 1440 ? Math.floor(minutes / 60) + "h" : Math.floor(minutes / 1440) + "d"
}

type Open = (projectId: string, threadId?: string, title?: string) => void

// The extra image describes a warning without changing the existing button name.
function warningDescription(active: boolean, name: string, status?: string) {
  if (active) return { "aria-label": status ? name + " " + status : name, "aria-description": "Approval unavailable" }
}

function SearchDialog({ nameEpoch, projects, open, close, ready, warnings }: {
  nameEpoch?: number; projects: Project[]; open: Open; close(): void; ready: boolean; warnings: Notice[]
}) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<Summary[]>([])
  const [next, setNext] = useState<Record<string, string>>({})
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController>(undefined)

  async function load(cursors?: Record<string, string>) {
    pending.current?.abort()
    const { signal } = pending.current = new AbortController()
    setBusy(true)
    setError("")
    try {
      const ids = cursors ? Object.keys(cursors) : projects.filter(p => p.available).map(p => p.id)
      const pages = await Promise.all(ids.map(id => search(id, query.trim(), cursors?.[id], signal)))
      if (signal.aborted) return
      setNext(Object.fromEntries(pages.flatMap((page, i) => page.next ? [[ids[i], page.next]] : [])))
      setResults(previous => [...(cursors ? previous : []), ...pages.flatMap(page => page.items)]
        .filter((row, i, all) => all.findIndex(s => sameTarget(s, row)) === i)
        .sort((a, b) => b.updatedAt - a.updatedAt))
    } catch (e) {
      if (!signal.aborted) setError(message(e))
    } finally { if (!signal.aborted) setBusy(false) }
  }

  useEffect(() => {
    setResults([])
    setNext({})
    setError("")
    setBusy(ready && !!query.trim())
    if (!ready) return
    const timer = window.setTimeout(() => { if (query.trim()) void load() }, 200)
    return () => { window.clearTimeout(timer); pending.current?.abort() }
  }, [query, projects, ready, nameEpoch])

  return <Modal title="Search chats" close={close}>
    <input aria-label="Search" type="search" maxLength={512} disabled={!ready} placeholder="Find a conversation"
      value={query} onChange={event => setQuery(event.target.value)} />
    {!ready && <p role="status">Reconnect to search chats.</p>}
    {results.map(row => {
      const project = projects.find(p => p.id === row.projectId)?.name
      const warning = warnings.some(n => sameTarget(n.target, row))
      return <button key={JSON.stringify([row.projectId, row.threadId])} className="thread"
        {...warningDescription(warning, row.title, project)}
        onClick={() => { close(); open(row.projectId, row.threadId, row.title) }}>
        <span className="fill cut">{row.title}</span><WarningMark active={warning} /><small className="cut">{project}</small>
      </button>
    })}
    {error && <p role="alert">{error}</p>}
    {busy ? <p role="status">Searching…</p> : Object.keys(next).length
      ? <button onClick={() => void load(next)}>Load more results</button>
      : ready && query.trim() && !results.length && !error && <p>No matching chats</p>}
    <div className="actions row"><button onClick={close}>Close</button></div>
  </Modal>
}

type Props = {
  usage: UsageController
  workspace: Workspace
  selected?: string
  target?: Target
  mobile: boolean
  close(): void
  open: Open
  options(project?: Project): void
  settings(section?: "subscription"): void
  logout(): void
}

export function Navigation({ usage, workspace, selected, target, mobile, close, open, options, settings, logout }: Props) {
  const { snapshot, connection } = workspace
  const [folded, setFolded] = useState<string[]>([])
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState("")
  const active = useRef<HTMLDivElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const online = connection === "connected"
  const ready = online && !!snapshot?.runtime.generation
  const threads = navigationRows(snapshot)
  const warnings = snapshot?.notices.filter(n => n.target && !n.dismissed) ?? []

  useEffect(() => {
    if (mobile) sidebar.current?.querySelector("button")?.focus()
  }, [mobile])
  useEffect(() => {
    setFolded(prev => prev.filter(id => id !== selected))
    active.current?.scrollIntoView?.({ block: "nearest" })
  }, [selected, target?.threadId, snapshot?.projects.length])

  function toggle(id: string) {
    if (folded.includes(id)) {
      setFolded(folded.filter(key => key !== id))
      if (online) workspace.refresh()
    } else setFolded([...folded, id])
  }

  return <>
    {mobile && <button className="veil" aria-label="Close projects" tabIndex={-1} onClick={close} />}
    <aside ref={sidebar} aria-label="Projects and chats" onKeyDown={event => {
      if (event.key === "Escape") close()
      if (mobile && event.key === "Tab") {
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, select")
        const first = controls[0], last = controls[controls.length - 1]
        if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus() }
        if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus() }
      }
    }}>
      <div className="brand row">
        <Logo /><span className="fill">Codex Web UI</span>
        <button className="ico" aria-label="Close sidebar" onClick={close}>{mobile ? <X size={18} /> : <PanelLeft size={18} />}</button>
      </div>
      <button className="find" disabled={!ready} onClick={() => setSearching(true)}><Search size={18} />Search chats</button>
      <div className="section row">
        <span className="fill">Projects</span>
        <button className="ico" aria-label="Add project" disabled={!online} onClick={() => options()}><FolderPlus size={17} /></button>
      </div>
      <div className="projects">
        {snapshot?.projects.map(p => {
          const rows = threads.filter(row => row.projectId === p.id).sort((a, b) => b.updatedAt - a.updatedAt)
          const hidden = folded.includes(p.id)
          const affected = warnings.filter(n => n.target?.projectId === p.id)
          const warning = affected.some(n => hidden || !rows.some(row => sameTarget(n.target, row)))
          const status = hidden ? attention(rows, snapshot.unread.some(m => m.projectId === p.id)) : undefined
          return <div key={p.id} ref={selected === p.id ? active : undefined} className="group">
            <div className="row folder">
              <button className="fill" aria-expanded={!hidden} onClick={() => toggle(p.id)} title={p.path}
                {...warningDescription(warning, p.name, status)}>
                {hidden ? <Folder size={18} /> : <FolderOpen size={18} />}
                <span className="cut">{p.name}</span>
                <WarningMark active={warning} /><Attention status={status} />
              </button>
              <button className="ico" aria-label={"Project options for " + p.name} onClick={() => options(p)}><Ellipsis size={16} /></button>
              <button className="ico" disabled={!ready || !p.available} aria-label={"New chat in " + p.name}
                onClick={() => open(p.id)}><SquarePen size={16} /></button>
            </div>
            {!p.available && <button className="unavailable" onClick={() => options(p)}>Unavailable · Reconnect</button>}
            {!hidden && rows.map(row => {
              const current = target && sameTarget(target, row)
              const warning = affected.some(n => sameTarget(n.target, row))
              const time = !row.unread && ["completed", "idle"].includes(row.state) ? age(row.updatedAt) : undefined
              const status = attention([row])
              return <button key={row.threadId} className={"thread" + (current ? " active" : "")}
                {...warningDescription(warning, row.title || "Conversation", time ?? status)}
                aria-current={current ? "page" : undefined} disabled={!ready || !p.available}
                onClick={() => open(p.id, row.threadId, row.title)}>
                <span className="fill cut">{row.title || "Conversation"}</span>
                <WarningMark active={warning} />
                {time ? <time>{time}</time> : <Attention status={status} />}
              </button>
            })}
            {!hidden && snapshot.next[p.id] && <button className="older" disabled={!ready || !p.available}
              aria-label={"Load older chats in " + p.name} onClick={() => {
                setError("")
                void workspace.loadThreads(p.id).catch(e => setError(message(e)))
              }}>Load older chats</button>}
          </div>
        })}
        {error && <p role="alert">{error}</p>}
      </div>
      <UsageWidget controller={usage} mobile={mobile} openSubscription={() => settings("subscription")} />
      <div className="server row">
        <div className="host"><Server size={17} /></div>
        <div className="fill cut"><b>{location.hostname}</b>
          <small><i className={"dot" + (ready ? "" : " stale")} />{ready ? "Connected" : online ? "Codex offline"
            : connection === "offline" ? "Disconnected" : "Connecting"}</small>
        </div>
        <button className="ico" aria-label="Settings" title="Settings" onClick={() => settings()}><Gear size={17} /></button>
        <button className="ico" aria-label="Sign out" title="Sign out" onClick={logout}><LogOut size={17} /></button>
      </div>
    </aside>
    {searching && snapshot && <SearchDialog nameEpoch={workspace.nameEpoch} projects={snapshot.projects} warnings={warnings} open={open} ready={ready} close={() => setSearching(false)} />}
  </>
}

export function SidebarToggle({ mobile, rows, unread, notices, show }: {
  mobile: boolean; rows: LiveSummary[]; unread: boolean; notices: Notice[]; show(): void
}) {
  const status = attention(rows, unread)
  const warning = notices.some(n => n.target && !n.dismissed)
  const description = [status, warning && "Approval unavailable"].filter(Boolean).join(" ")
  return <button className="ico toggle" aria-label={mobile ? "Projects and chats" : "Open sidebar"}
    aria-describedby={description ? "project-attention" : undefined} onClick={show}>
    {mobile ? <Menu size={21} /> : <PanelLeft size={18} />}
    <Attention status={status} />
    <WarningMark active={warning} />
    {description && <span hidden id="project-attention">{description}</span>}
  </button>
}
