import { Component, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import { PreviewScope, usePreview } from "./Preview"
import { AssistantMarkdown, CopyButton } from "./AssistantMarkdown"
import { LoaderCircle, Terminal } from "lucide-react"
import { imageBytes, type Item, type Target } from "../shared/api"
import { sameTarget, unreadTurnId, type LiveTurn, type Snapshot } from "../shared/events"
import type { Notice } from "../shared/notices"
import { WarningBanner, WarningDetail } from "./ApprovalWarnings"
import { ApiError, message, request, stopAgent } from "./client"
import { Logo } from "./Navigation"
import { AgentActivity } from "./AgentActivity"
import { RequestGroup } from "./RequestGroup"
import type { RequestProps } from "./RequestForm"
import { answerRequest, type Workspace } from "./workspace"

export type ConversationProps = { target: Target; workspace: Workspace; covered?: boolean; focusToken?: string }

function activityLabel(value: string) {
  if (value === "commandExecution") return "Command"
  if (value === "mcpToolCall") return "MCP tool call"
  const words = value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const HistoryImage = memo(function HistoryImage({ url }: { url: string | null }) {
  const [failed, setFailed] = useState<string>()
  if (!url || url === failed || url.length > 32 + Math.ceil(imageBytes / 3) * 4 ||
      !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) {
    return <small>Image unavailable</small>
  }
  return <img alt="Attached image" width={320} height={200} src={url} onError={() => setFailed(url)} />
})

function CommandActivity({ item }: { item: Item }) {
  const { text, status, exitCode, output } = item
  const commandId = useId()
  const body = useRef<HTMLDivElement>(null)
  const command = useRef<HTMLSpanElement>(null)
  const firstBreak = text.search(/[\r\n]/)
  const multiline = firstBreak !== -1
  const [overflow, setOverflow] = useState(false)
  const [expandedWidth, setExpandedWidth] = useState<number>()
  const expanded = expandedWidth !== undefined
  const foldable = multiline || overflow

  useLayoutEffect(() => {
    if (multiline) return
    const container = body.current!
    // While expanded the label wraps. Use its width from just before expansion.
    const measure = () => {
      const width = expandedWidth ?? command.current?.scrollWidth
      if (width === undefined || !container.clientWidth) return
      const clipped = width > container.clientWidth
      setOverflow(clipped)
      if (!clipped) setExpandedWidth(undefined)
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [multiline, expandedWidth])

  const state = [status && activityLabel(status), exitCode != null && "Exit " + exitCode].filter(Boolean).join(" · ")
  const label = <span id={commandId} ref={command} className={expanded ? undefined : "command-preview"}>
    {multiline && !expanded ? text.slice(0, firstBreak) + "…" : text}
  </span>
  const description = foldable ? state : <>{label}{state && " · " + state}</>
  return <div className="activity command-activity">
    {(!output || foldable) && <Terminal size={15} />}
    <div ref={body}>
      {foldable && <div className="row command-line">
        {label}
        <button type="button" aria-controls={commandId} aria-expanded={expanded} onClick={() => setExpandedWidth(expanded ? undefined : command.current?.scrollWidth)}>
          {expanded ? "Collapse" : "Expand"}
        </button>
      </div>}
      {output ? <details>
        <summary>{description || "Output"}</summary>
        <pre>{output}</pre>
      </details> : description && <div>{description}</div>}
    </div>
  </div>
}

const TranscriptItem = memo(function TranscriptItem({ item, target, turnId, final }: { item: Item; target: Target; turnId: string; final: boolean }) {
  if (item.type === "userMessage") return <div className="user">
    {item.images?.map((url, i) => <HistoryImage key={i} url={url} />)}
    {item.text}
  </div>
  if (item.type === "agentMessage") return <AssistantMarkdown text={item.text} message={{ projectId: target.projectId, threadId: target.threadId, itemId: item.id, turnId, final }} />
  if (item.type === "commandExecution" && item.text) return <CommandActivity key={item.text} item={item} />
  const description = <>{item.text || activityLabel(item.type)}{item.status && " · " + activityLabel(item.status)}
    {item.exitCode != null && " · Exit " + item.exitCode}</>
  return item.output ? <details className="activity">
    <summary>{description}</summary><pre>{item.output}</pre>
  </details> : <div className="row activity"><Terminal size={15} />{description}</div>
})

const states = { completed: "Completed", inProgress: "Working…", failed: "Failed", interrupted: "Interrupted", unknown: "Status unknown" }

function TurnContent({ target, turn, waiting, refresh }: { target: Target; turn: LiveTurn; waiting: boolean; refresh(): void }) {
  const working = turn.state === "inProgress"
  const failed = !working && turn.state !== "completed"
  return <>
    {turn.items.map((item, index) => <div key={item.id}>
      {item.type !== "userMessage" && (!index || turn.items[index - 1].type === "userMessage") &&
        <div className="row by"><Logo />Codex</div>}
      <TranscriptItem item={item} target={target} turnId={turn.id} final={!working && turn.state !== "unknown"} />
    </div>)}
    <div className={"row activity " + (failed ? "failed" : waiting ? "waiting" : "")}>
      {working && !waiting && <LoaderCircle className="working" size={16} />}
      {waiting ? "Waiting for input" : states[turn.state]}
      {failed && <button onClick={refresh}>Refresh conversation</button>}
    </div>
    {turn.error && <p role="alert">{turn.error}</p>}
  </>
}

function useReadMarker(target: Target, turnId?: string) {
  const end = useRef<HTMLDivElement>(null)
  const { projectId, threadId } = target
  useEffect(() => {
    if (!turnId || !end.current || typeof IntersectionObserver === "undefined") return
    let active = true
    let visible = false
    let sent = false
    function acknowledge() {
      if (!active || sent || !visible || document.hidden || !end.current) return
      sent = true
      void request("/api/read", { method: "POST", body: JSON.stringify({ projectId, threadId, turnId }) })
        .catch(() => { sent = false })
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; acknowledge() })
    observer.observe(end.current)
    document.addEventListener("visibilitychange", acknowledge)
    return () => {
      active = false
      observer.disconnect()
      document.removeEventListener("visibilitychange", acknowledge)
    }
  }, [projectId, threadId, turnId])
  return end
}

export function Conversation(props: ConversationProps) {
  const { target, workspace: { snapshot } } = props
  if (!snapshot || !sameTarget(snapshot.target, target)) return null
  return <Transcript key={JSON.stringify([target.projectId, target.threadId])} {...props} snapshot={snapshot} />
}

type AnchorProps = { article: RefObject<HTMLElement | null>; notices: Notice[]; stream?: LiveTurn[]; children: ReactNode }
type Anchor = { element: HTMLElement; top: number }

// Measure before React inserts the banner or changes earlier turns. Doing this
// at commit time avoids scanning the transcript on every scroll or live delta.
class TranscriptAnchor extends Component<AnchorProps, {}, Anchor | null> {
  getSnapshotBeforeUpdate(previous: AnchorProps) {
    const article = this.props.article.current
    if (!article) return null
    const noticesChanged = previous.notices !== this.props.notices
    if (!noticesChanged && (!this.props.stream || previous.stream === this.props.stream)) return null
    const { top, bottom } = article.getBoundingClientRect()
    for (const element of article.querySelectorAll<HTMLElement>(".inline-request")) {
      const rect = element.getBoundingClientRect()
      if (rect.bottom > top && rect.top < bottom) return { element, top: rect.top - top }
    }
    if (!noticesChanged) return null
    for (const element of article.querySelectorAll<HTMLElement>("section, .warning-detail")) {
      const rect = element.getBoundingClientRect()
      if (rect.bottom <= top) continue
      // An insertion inside a turn can move a warning without moving its section.
      for (const child of element.querySelectorAll<HTMLElement>(".warning-detail")) {
        const bounds = child.getBoundingClientRect()
        if (bounds.bottom > top && bounds.top < bottom) return { element: child, top: bounds.top - top }
      }
      return { element, top: rect.top - top }
    }
    return null
  }

  componentDidUpdate(_previous: AnchorProps, _state: {}, anchor: Anchor | null) {
    const article = this.props.article.current
    if (anchor?.element.isConnected && article) {
      const top = anchor.element.getBoundingClientRect().top - article.getBoundingClientRect().top
      article.scrollTop += top - anchor.top
    }
  }

  render() { return this.props.children }
}

function Transcript({ workspace, target, snapshot, covered, focusToken }: ConversationProps & { snapshot: Snapshot }) {
  const { turns, runtime } = snapshot
  const online = workspace.connection === "connected"
  const preview = usePreview(!covered && online && !!runtime.generation &&
    snapshot.projects.some(p => p.id === target.projectId && p.available), runtime.generation)
  const activity = (snapshot.activity ?? []).find(a => sameTarget(a.target, target))
  const [review, setReview] = useState<string>()
  const pending = snapshot.pending.filter(p => sameTarget(p, target) && p.generation === runtime.generation)
  const agents = useMemo(() => activity?.agents.map((agent, index, agents) => agents.some(other =>
    other.label === agent.label && other.agentToken !== agent.agentToken) ? { ...agent, label: agent.label + " " + (index + 1) } : agent), [activity?.agents])
  useLayoutEffect(() => { if (review) setReview(undefined) }, [review])
  function displayLabel(p: RequestProps["request"]) {
    const worker = agents?.find(agent => agent.agentToken === p.source?.agentToken)
    return worker?.label ?? p.source?.label ?? "Main task"
  }
  const notices = snapshot.notices.filter(n => sameTarget(n.target, target))
  const unread = unreadTurnId(snapshot, target)
  const marker = online && !covered && !preview.expanded && turns.items.some(t => t.id === unread && t.state === "completed") ? unread : undefined
  const read = useReadMarker(target, marker)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [delivery, setDelivery] = useState<{ token: string; message: string }>()
  const article = useRef<HTMLElement>(null)
  const following = useRef(true)
  const anchor = useRef<Anchor & { cursor: string | null } | null>(null)

  useLayoutEffect(() => {
    const el = article.current!
    const saved = anchor.current
    if (focusToken) { following.current = false; return }
    if (saved && turns.next !== saved.cursor) {
      if (saved.element.isConnected) el.scrollTop += saved.element.getBoundingClientRect().top - saved.top
      anchor.current = null
    } else if (following.current) el.scrollTop = el.scrollHeight
  }, [turns, snapshot.pending, focusToken])

  async function older() {
    const first = article.current?.querySelector("section")
    if (first) anchor.current = { element: first, top: first.getBoundingClientRect().top, cursor: turns.next }
    following.current = false
    setLoading(true)
    setError("")
    try { await workspace.loadTurns() }
    catch (e) { anchor.current = null; setError(message(e)) }
    finally { setLoading(false) }
  }
  const answer: RequestProps["onAnswer"] = async (key, decision) => {
    setDelivery(undefined)
    try { await answerRequest(key, decision, pending.find(p => p.token === key.token)?.source?.agentToken) }
    catch (e) {
      if (!(e instanceof ApiError && e.status === 400)) {
        setDelivery({ token: key.token, message: e instanceof ApiError && e.status === 409
          ? "Request expired or already answered." : "Delivery uncertain. Check the conversation." })
        workspace.refresh()
      }
      throw e
    }
  }
  function summaryFor(p: RequestProps["request"]) {
    if (p.kind !== "file") return
    if (p.source) return p.fileSummary
    return turns.items.find(turn => turn.id === p.turnId)?.items
      .find(item => item.type === "fileChange" && item.id === p.scope.itemId)?.text
  }

  const detail = (notice: Notice) => <WarningDetail key={notice.id} notice={notice} workspace={workspace} />
  const transcript = <article ref={article} aria-label="Conversation" onScroll={event => {
    const el = event.currentTarget
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 3
    if (anchor.current) anchor.current.top = anchor.current.element.getBoundingClientRect().top
  }}>
    <div className="wrap chat">
      <div className="row chat-tools">
        {turns.next && <button disabled={loading || !online} onClick={older}>Load older turns</button>}
        <span className="fill" /><CopyButton label="Copy thread ID" text={target.threadId} />
      </div>
      {notices.filter(n => !turns.items.some(t => t.id === n.turnId)).map(detail)}
      {turns.items.toReversed().map(turn => {
        const questions = pending.filter(p => !p.source && p.turnId === turn.id)
        return <section key={turn.id}>
          <TurnContent target={target} turn={turn} waiting={!!questions.length} refresh={workspace.refresh} />
          {turn.id === marker && <div ref={read} className="result-end" />}
          {notices.filter(n => n.turnId === turn.id).map(detail)}
        </section>
      })}
      {!!pending.length && <RequestGroup requests={pending} displayLabel={displayLabel} focusToken={focusToken ?? review} summaryFor={summaryFor}
        onAnswer={answer} enabled={online && !covered && !preview.expanded} />}
      {delivery && !pending.some(p => p.token === delivery.token) && <p role="status">{delivery.message}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </article>
  return <TranscriptAnchor article={article} notices={snapshot.notices}
    stream={pending.length && !following.current && !anchor.current ? turns.items : undefined}>
    <WarningBanner notices={notices} workspace={workspace} />
    <PreviewScope.Provider value={preview}>{transcript}</PreviewScope.Provider>
    {activity && agents && <AgentActivity activity={{ ...activity, agents }} pending={pending}
      generation={runtime.generation ?? ""} enabled={online && !covered && !preview.expanded}
      stop={async input => {
        try { await stopAgent(input) }
        catch (error) { workspace.refresh(); throw error }
      }} review={token => { following.current = false; setReview(token) }} />}
  </TranscriptAnchor>
}
