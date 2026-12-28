import { useEffect, useRef, useState } from "react"
import { Folder, Pencil } from "lucide-react"
import type { Project, Target } from "../shared/api"
import { sameTarget } from "../shared/events"
import { message, request } from "./client"
import { WarningBanner, WarningScope } from "./ApprovalWarnings"
import { RenameConversation } from "./RenameConversation"
import type { NameState } from "../shared/names"
import { Composer } from "./Composer"
import { Conversation } from "./Conversation"
import { saveOutstanding } from "./drafts"
import { Logo, Navigation, SidebarToggle } from "./Navigation"
import { ProjectDialog } from "./ProjectDialog"
import { lastSelection, storage, useSession } from "./session"
import { useUsage } from "./useUsage"
import { useWorkspace } from "./workspace"
import "./theme.css"

function linkedTarget(): Target | undefined {
  const match = location.hash.match(/^#\/p\/([^/]+)\/t\/([^/]+)$/)
  if (match) {
    try { return { projectId: decodeURIComponent(match[1]), threadId: decodeURIComponent(match[2]) } }
    catch { return undefined }
  }
}

function link(target?: Target) {
  return target ? "/#/p/" + encodeURIComponent(target.projectId) + "/t/" + encodeURIComponent(target.threadId) : "/"
}

export function App() {
  const auth = useSession()
  const [theme, setTheme] = useState(() => storage("theme") ?? "system")
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    if (!auth.session && !auth.pending && !auth.error) saveOutstanding([])
  }, [auth.session, auth.pending, auth.error])
  if (auth.session) return <WorkspaceView logout={auth.logout} error={auth.error} theme={theme}
    appearance={value => { storage("theme", value); setTheme(value) }} />
  return <main className="login">
    <form className="modal" onSubmit={event => {
      event.preventDefault()
      const password = event.currentTarget.elements.namedItem("password") as HTMLInputElement
      void auth.authenticate(password.value)
    }}>
      <h1 className="row"><Logo />Codex Web UI</h1>
      <label>Owner password
        <input required name="password" type="password" autoComplete="current-password" disabled={auth.pending} />
      </label>
      {auth.error && <p role="alert">{auth.error}</p>}
      <button className="primary" disabled={auth.pending}>Sign in</button>
    </form>
  </main>
}

type Props = { theme: string; appearance(value: string): void; logout(): void; error: string }

function WorkspaceView({ theme, appearance, logout, error }: Props) {
  const [target, setTarget] = useState(() => linkedTarget() ?? lastSelection())
  const pencil = useRef<HTMLButtonElement>(null)
  const [renaming, setRenaming] = useState<NameState>()
  const [picked, setPicked] = useState<{ target: Target; title: string }>()
  const [draftProject, setDraftProject] = useState<string>()
  const [dialog, setDialog] = useState<Project | null>()
  const [runtimeError, setRuntimeError] = useState("")
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 720px)").matches)
  const [visible, setVisible] = useState(!mobile)
  const area = useRef<HTMLElement>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    function fit() {
      if (!area.current || !viewport) return
      area.current.style.height = viewport.scale === 1 ? viewport.height + "px" : ""
      area.current.style.top = viewport.scale === 1 ? viewport.offsetTop + "px" : ""
    }
    fit()
    viewport.addEventListener("resize", fit)
    viewport.addEventListener("scroll", fit)
    return () => {
      viewport.removeEventListener("resize", fit)
      viewport.removeEventListener("scroll", fit)
    }
  }, [])
  const restoreFocus = useRef(false)
  const workspace = useWorkspace(target)
  const usage = useUsage(workspace)
  const { snapshot, connection, invalid } = workspace
  const online = connection === "connected"
  const ready = online && !!snapshot?.runtime.generation
  const selected = target?.projectId ?? draftProject
  const project = snapshot?.projects.find(p => p.id === selected)
  const verified = !!target && !!snapshot && sameTarget(snapshot.target, target)
  const summary = verified && snapshot.summaries.find(s => sameTarget(target, s))
  const metadata = verified && snapshot.selectedName && sameTarget(snapshot.selectedName, target) ? snapshot.selectedName : undefined
  useEffect(() => {
    if (renaming && (!target || !sameTarget(renaming, target) || invalid || !project?.available)) setRenaming(undefined)
  }, [target, invalid, project?.available, renaming])
  const latest = verified && snapshot.turns.items[0]
  const activeTurnId = latest && latest.state === "inProgress" ? latest.id : undefined
  // Selecting a result refreshes the first sidebar page. Older conversations
  // may only have a title in the search result or the previous sidebar page.
  const previous = picked && target && sameTarget(picked.target, target) ? picked.title : undefined
  let title = project ? "New chat" : "Projects"
  if (target) title = workspace.historyError ? previous ?? "Conversation unavailable" : "Opening chat…"
  if (verified) {
    title = metadata?.title || (summary && summary.title) || previous || snapshot.turns.items
      .findLast(turn => turn.items.some(item => item.type === "userMessage"))?.items
      .find(item => item.type === "userMessage")?.text.slice(0, 100) || "Conversation"
  }

  useEffect(() => {
    const media = matchMedia("(max-width: 720px)")
    function resize() { setMobile(media.matches); setVisible(!media.matches) }
    media.addEventListener("change", resize)
    function route() { setTarget(linkedTarget()); setDraftProject(undefined) }
    window.addEventListener("popstate", route)
    return () => { media.removeEventListener("change", resize); window.removeEventListener("popstate", route) }
  }, [])

  useEffect(() => {
    if (!online || !snapshot) return
    if (target && invalid && sameTarget(target, invalid)) {
      const last = lastSelection()
      const fallback = last && !sameTarget(last, invalid) ? last : undefined
      if (!fallback) storage("selection", null)
      history.replaceState(null, "", link(fallback))
      setTarget(fallback)
    } else if (target && verified) {
      storage("selection", JSON.stringify(target))
      history.replaceState(null, "", link(target))
    } else if (draftProject && !project) setDraftProject(undefined)
    if (dialog && !snapshot.projects.some(p => p.id === dialog.id)) setDialog(undefined)
  }, [online, snapshot?.projects, verified, target, invalid, draftProject, dialog])

  useEffect(() => {
    if (!visible && restoreFocus.current) {
      document.querySelector<HTMLButtonElement>(".toggle")?.focus()
      restoreFocus.current = false
    }
  }, [visible])

  function open(projectId: string, threadId?: string, title?: string) {
    const next = threadId ? { projectId, threadId } : undefined
    setPicked(next && title ? { target: next, title } : undefined)
    if (link(target) === link(next)) workspace.refresh()
    else history.pushState(null, "", link(next))
    setTarget(next)
    setDraftProject(threadId ? undefined : projectId)
    if (mobile) setVisible(false)
  }

  async function retry() {
    setRuntimeError("")
    try { await request("/api/runtime/retry", { method: "POST" }) }
    catch (e) { setRuntimeError(message(e)) }
    workspace.refresh()
  }

  return <WarningScope>
    {visible && <Navigation usage={usage} workspace={workspace} selected={selected} target={target} mobile={mobile} open={open}
      close={() => { restoreFocus.current = true; setVisible(false) }} options={p => setDialog(p ?? null)}
      theme={theme} appearance={appearance} logout={logout} />}
    <main ref={area} inert={mobile && visible}>
      <header className="row">
        {!visible && <SidebarToggle mobile={mobile} rows={snapshot?.summaries ?? []} notices={snapshot?.notices ?? []}
          unread={!!snapshot?.unread.length} show={() => setVisible(true)} />}
        {!mobile && project && <div className="row crumb">
          <Folder size={17} /><span className="cut">{project.name}</span><span className="slash">/</span>
        </div>}
        <div className="fill cut">
          <h1 className="cut">{title}</h1>
          {mobile && project && <small>{project.name}</small>}
        </div>
        {verified && (metadata || snapshot.turns.items.length > 0) && <button ref={pencil} className="ico" aria-label="Rename conversation" disabled={!ready || !project?.available || !metadata}
          onClick={() => setRenaming(metadata)}><Pencil size={18} /></button>}
      </header>
      {snapshot && <WarningBanner notices={snapshot.notices.filter(n => !n.target)} workspace={workspace} />}
      {error && <p className="warning" role="alert">{error}</p>}
      {connection === "offline" && <div className="warning row" role="status">
        <span className="fill">Disconnected. {snapshot ? "Your view is stale." : "A connection is required."} {workspace.error}</span>
        <button onClick={workspace.refresh}>Reconnect</button>
      </div>}
      {connection === "connecting" && workspace.stale && <div className="warning" role="status">
        Reconnecting. Your view is stale.
      </div>}
      {snapshot && !snapshot.runtime.generation && <div className="warning row" role="status">
        <span className="fill">{runtimeError || snapshot.runtime.message}</span>
        <button disabled={!online} onClick={retry}>Retry Codex</button>
      </div>}
      {project && !project.available && <div className="warning row" role="status">
        <span className="fill">Project unavailable</span><button onClick={() => setDialog(project)}>Reconnect directory</button>
      </div>}
      {target && workspace.historyError && <div className="empty" role="alert">
        <span>{workspace.historyError}</span>
        <button onClick={workspace.refresh}>Retry history</button>
      </div>}
      {verified && <Conversation workspace={workspace} target={target} covered={!!renaming || (mobile && visible) || dialog !== undefined} />}
      {!snapshot && connection === "connecting" && <div className="empty" role="status">Connecting…</div>}
      {snapshot && !target && (project ? <div className="empty">
        <Logo /><strong>New chat</strong><span>{project.name}</span>
      </div> : <div className="empty">
        <Logo /><h2>{snapshot.projects.length ? "Choose a project" : "Add project"}</h2>
        {snapshot.projects.map(p => <button key={p.id} className="row project-choice" disabled={!online || (p.available && !ready)}
          onClick={() => p.available ? open(p.id) : setDialog(p)}>
          <Folder size={17} /><span className="cut">{p.name}</span>{!p.available && " · Unavailable"}
        </button>)}
        <button className="primary" disabled={!online} onClick={() => setDialog(null)}>Add project</button>
      </div>)}
      <Composer projectId={selected ?? ""} threadId={target?.threadId} workspace={workspace}
        activeTurnId={activeTurnId}
        onDraft={id => open(id)} onCreated={next => open(next.projectId, next.threadId)} />
    </main>
    {renaming && target && sameTarget(renaming, target) && <RenameConversation value={metadata ?? renaming}
      ready={ready && !!metadata && !!project?.available} close={() => { setRenaming(undefined); pencil.current?.focus() }} refresh={workspace.refresh} />}
    {dialog !== undefined && <ProjectDialog project={dialog ?? undefined} enabled={online}
      close={() => setDialog(undefined)} saved={id => {
        setDialog(undefined)
        if (id) open(id)
        else workspace.refresh()
      }} />}
  </WarningScope>
}
