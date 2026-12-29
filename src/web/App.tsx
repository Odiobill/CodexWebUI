import type { ReviewerState } from "../shared/reviewer"
import { Settings, type Section } from "./Settings"
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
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
import { Logo, Navigation, navigationRows, SidebarToggle } from "./Navigation"
import { ProjectDialog } from "./ProjectDialog"
import { lastSelection, storage, useSession } from "./session"
import { useUsage } from "./useUsage"
import { createSoundNotifier } from "./notifications"
import { useWorkspace } from "./workspace"
import { artifactId } from "../shared/artifacts"
import { ArtifactReader } from "./ArtifactReader"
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
  if (!location.pathname.startsWith("/artifacts/")) return <SessionView />
  const id = artifactId.safeParse(location.pathname.slice("/artifacts/".length)).data
  if (!id || location.href !== location.origin + "/artifacts/" + id) {
    return <main className="empty" role="alert">Invalid artifact link</main>
  }
  return <SessionView id={id} />
}

function SessionView({ id }: { id?: string }) {
  const auth = useSession(id)
  const [theme, setTheme] = useState(() => storage("theme") ?? "system")
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  useEffect(() => {
    if (!id && !auth.session && !auth.pending && !auth.error) saveOutstanding([])
  }, [id, auth.session, auth.pending, auth.error])
  if (id && auth.session) return <ArtifactReader id={id} />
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
  const [settings, setSettings] = useState<Section | null>()
  const [currentReviewer, setCurrentReviewer] = useState<ReviewerState>()
  const covered = settings !== undefined
  const invoker = useRef<HTMLElement | null>(null)
  const [reveal, setReveal] = useState<string>()
  const returning = useRef(false)
  const destination = useRef<{ target: Target | null; token: string }>(undefined)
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
  const notifier = useRef<ReturnType<typeof createSoundNotifier>>(undefined)
  useEffect(() => {
    const current = notifier.current = createSoundNotifier()
    return current.close
  }, [])
  const workspace = useWorkspace(target, cue => notifier.current?.live(cue), id => notifier.current?.cancel(id))
  const usage = useUsage(workspace)
  const { snapshot, connection, invalid } = workspace
  const online = connection === "connected"
  const ready = online && !!snapshot?.runtime.generation
  const selected = target?.projectId ?? draftProject
  const project = snapshot?.projects.find(p => p.id === selected)
  const verified = !!target && !!snapshot && sameTarget(snapshot.target, target)
  const obscured = covered || !!renaming || (mobile && visible) || dialog !== undefined
  useLayoutEffect(() => {
    notifier.current?.viewing(verified && !obscured ? target : null, snapshot?.selectedAlias)
  }, [verified, obscured, target, snapshot?.selectedAlias])
  const summary = verified && snapshot.summaries.find(s => sameTarget(target, s))
  const metadata = verified && snapshot.selectedName && sameTarget(snapshot.selectedName, target) ? snapshot.selectedName : undefined
  useEffect(() => {
    if (renaming && (!target || !sameTarget(renaming, target) || invalid || !project?.available)) setRenaming(undefined)
  }, [target, invalid, project?.available, renaming])
  const latest = verified && snapshot.turns.items[0]
  const activeTurnId = latest && latest.state === "inProgress" ? latest.id : undefined
  const titleBusy = verified && (activeTurnId || (summary && (summary.state === "active" || summary.state === "waiting")) ||
    snapshot.pending.some(p => sameTarget(p, target)) || snapshot.activity?.some(a => sameTarget(a.target, target) && a.agents.length))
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

  function showSettings(section?: "subscription") {
    invoker.current = document.activeElement as HTMLElement
    if (mobile) setVisible(false)
    const first = mobile ? null : section ?? "appearance"
    history.pushState({ settings: first, depth: 1 }, "")
    if (mobile && section) history.pushState({ settings: section, depth: 2 }, "")
    setSettings(section ?? first)
  }
  function selectSection(section: Section) {
    if (mobile && !settings) history.pushState({ settings: section, depth: 2 }, "")
    else history.replaceState({ settings: section, depth: history.state?.depth ?? 1 }, "")
    setSettings(section)
  }
  function leave() {
    if (returning.current) return
    returning.current = true
    if (history.state?.depth) history.go(-history.state.depth)
    else { returning.current = false; setSettings(undefined) }
  }
  const route = useEffectEvent(() => {
    returning.current = false
    if (history.state && "settings" in history.state) {
      if (!mobile && settings && history.state.settings === null) { history.back(); return }
      setSettings(history.state.settings)
      return
    }
    if (!covered) { setTarget(linkedTarget()); setDraftProject(undefined); return }
    setSettings(undefined)
    const next = destination.current
    destination.current = undefined
    history.replaceState(null, "", link(target))
    if (!next || !snapshot || !online) return
    const prompt = snapshot.pending.find(p => p.token === next.token && ready && p.generation === snapshot.runtime.generation)
    const notice = snapshot.notices.find(n => n.id === next.token && !n.dismissed)
    if (!prompt && !notice) return
    if (next.target) {
      if (!sameTarget(prompt ?? notice?.target ?? null, next.target) ||
        !snapshot.projects.some(p => p.id === next.target?.projectId && p.available)) return
      if (!sameTarget(target ?? null, next.target)) open(next.target.projectId, next.target.threadId)
    }
    setReveal((prompt ? "request-" : "approval-warning-") + next.token)
  })
  useLayoutEffect(() => {
    if (covered) return
    if (reveal) {
      if (!online || (target && !verified && !invalid)) return
      const element = document.getElementById(reveal)
      element?.focus({ preventScroll: true })
      element?.scrollIntoView?.({ block: "center" })
      setReveal(undefined)
      invoker.current = null
    } else if (invoker.current) {
      const previous = invoker.current
      const fallback = document.querySelector<HTMLElement>(mobile ? ".toggle" : 'button[aria-label="Settings"]')
      if (previous.isConnected && previous !== document.body) previous.focus()
      else fallback?.focus()
      invoker.current = null
    }
  }, [covered, reveal, online, verified, invalid, target, mobile])
  useEffect(() => {
    const media = matchMedia("(max-width: 720px)")
    function resize() {
      const current = history.state
      if (media.matches && current?.settings && current.depth === 1) {
        history.replaceState({ settings: null, depth: 1 }, "")
        history.pushState({ settings: current.settings, depth: 2 }, "")
      }
      setMobile(media.matches)
      setVisible(!media.matches)
    }
    media.addEventListener("change", resize)
    const onPop = () => route()
    window.addEventListener("popstate", onPop)
    return () => { media.removeEventListener("change", resize); window.removeEventListener("popstate", onPop) }
  }, [])

  useEffect(() => {
    if (!online || !snapshot) return
    if (target && invalid && sameTarget(target, invalid)) {
      const last = lastSelection()
      const fallback = last && !sameTarget(last, invalid) ? last : undefined
      if (!fallback) storage("selection", null)
      if (covered) leave()
      else history.replaceState(null, "", link(fallback))
      setTarget(fallback)
    } else if (target && verified) {
      storage("selection", JSON.stringify(target))
      if (!covered) history.replaceState(null, "", link(target))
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
    else if (!covered) history.pushState(null, "", link(next))
    setTarget(next)
    setDraftProject(threadId ? undefined : projectId)
    if (mobile) setVisible(false)
  }

  function openFromSidebar(projectId: string, threadId?: string, title?: string) {
    const prompt = threadId && snapshot?.pending.find(p => p.generation === snapshot.runtime.generation &&
      sameTarget(p, { projectId, threadId }))
    if (prompt) setReveal("request-" + prompt.token)
    open(projectId, threadId, title)
  }

  async function retry() {
    setRuntimeError("")
    try { await request("/api/runtime/retry", { method: "POST" }) }
    catch (e) { setRuntimeError(message(e)) }
    workspace.refresh()
  }

  return <WarningScope>
    <div className="workspace-layer" inert={covered} aria-hidden={covered || undefined}>
    {visible && <Navigation usage={usage} workspace={workspace} selected={selected} target={target} mobile={mobile} open={openFromSidebar}
      close={() => { restoreFocus.current = true; setVisible(false) }} options={p => setDialog(p ?? null)}
      settings={showSettings} logout={logout} />}
    <main ref={area} inert={mobile && visible}>
      <header className="row">
        {!visible && <SidebarToggle mobile={mobile} rows={navigationRows(snapshot)} notices={snapshot?.notices ?? []}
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
      {verified && <Conversation workspace={workspace} target={target}
        focusToken={reveal?.startsWith("request-") ? reveal.slice("request-".length) : undefined}
        covered={obscured} />}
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
      <Composer onReviewer={setCurrentReviewer} projectId={selected ?? ""} threadId={target?.threadId} workspace={workspace}
        activeTurnId={activeTurnId}
        onDraft={id => open(id)} onCreated={next => open(next.projectId, next.threadId)} />
    </main>
    {renaming && target && sameTarget(renaming, target) && <RenameConversation value={metadata ?? renaming}
      titlesAvailable={!!snapshot?.titlesAvailable}
      source={latest ? latest.id : undefined}
      generationBlocked={titleBusy ? "This conversation is busy. Wait for work to finish."
        : !latest || latest.state !== "completed" ? "The latest exchange must be successful to generate a title." : undefined}
      ready={ready && !!metadata && !!project?.available} close={() => { setRenaming(undefined); pencil.current?.focus() }} refresh={workspace.refresh} />}
    {dialog !== undefined && <ProjectDialog project={dialog ?? undefined} enabled={online}
      close={() => setDialog(undefined)} saved={id => {
        setDialog(undefined)
        if (id) open(id)
        else workspace.refresh()
      }} />}
    </div>
    {covered && <Settings current={currentReviewer} section={settings} mobile={mobile} workspace={workspace} usage={usage} theme={theme}
      appearance={appearance} select={selectSection} back={() => mobile && settings ? history.back() : leave()}
      close={leave} review={(target, token) => { destination.current = { target, token }; leave() }} />}
  </WarningScope>
}
