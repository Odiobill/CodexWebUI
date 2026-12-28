import { Component, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react"
import Markdown, { type Components } from "react-markdown"
import { Check, Copy, LoaderCircle, Terminal } from "lucide-react"
import { imageBytes, type Item, type Target } from "../shared/api"
import { sameTarget, unreadTurnId, type LiveTurn, type Snapshot } from "../shared/events"
import type { Notice } from "../shared/notices"
import { WarningBanner, WarningDetail } from "./ApprovalWarnings"
import { ApiError, message, request } from "./client"
import { Logo } from "./Navigation"
import { RequestForm, type RequestProps } from "./RequestForm"
import type { Workspace } from "./workspace"

export type ConversationProps = { target: Target; workspace: Workspace; covered?: boolean }

function CopyButton({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState("")
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(""), 2000)
    return () => window.clearTimeout(timer)
  }, [status])
  async function copy() {
    try { await navigator.clipboard.writeText(text); setStatus("Copied") }
    catch { setStatus("Copy failed") }
  }
  return <button type="button" className="copy" aria-label={label} title={label} onClick={copy}>
    {status === "Copied" ? <Check size={15} /> : <Copy size={15} />}
    <span aria-live="polite">{status || label}</span>
  </button>
}

const components: Components = {
  img: () => null,
  a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>,
  pre: ({ node, children }) => {
    const code = node?.children[0]
    const value = code?.type === "element" && code.children[0]
    const language = code?.type === "element" && String(code.properties.className ?? "").replace(/^language-/, "")
    return <div className="term">
      <div className="row"><Terminal size={15} /><span className="fill cut">{language || "Code"}</span>
        <CopyButton text={value && value.type === "text" ? value.value : ""} label="Copy code" /></div>
      <pre>{children}</pre>
    </div>
  },
}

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

const TranscriptItem = memo(function TranscriptItem({ item }: { item: Item }) {
  if (item.type === "userMessage") return <div className="user">
    {item.images?.map((url, i) => <HistoryImage key={i} url={url} />)}
    {item.text}
  </div>
  if (item.type === "agentMessage") return <Markdown skipHtml components={components}
    urlTransform={(url, attr) => attr === "href" && /^https?:\/\//i.test(url) ? url : ""}>{item.text}</Markdown>
  const description = <>{item.text || activityLabel(item.type)}{item.status && " · " + activityLabel(item.status)}
    {item.exitCode != null && " · Exit " + item.exitCode}</>
  return item.output ? <details className="activity">
    <summary>{description}</summary><pre>{item.output}</pre>
  </details> : <div className="row activity"><Terminal size={15} />{description}</div>
})

const states = { completed: "Completed", inProgress: "Working…", failed: "Failed", interrupted: "Interrupted", unknown: "Status unknown" }

function TurnContent({ turn, waiting, refresh }: { turn: LiveTurn; waiting: boolean; refresh(): void }) {
  const working = turn.state === "inProgress"
  const failed = !working && turn.state !== "completed"
  return <>
    {turn.items.map((item, index) => <div key={item.id}>
      {item.type !== "userMessage" && (!index || turn.items[index - 1].type === "userMessage") &&
        <div className="row by"><Logo />Codex</div>}
      <TranscriptItem item={item} />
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

type AnchorProps = { article: RefObject<HTMLElement | null>; notices: Notice[]; children: ReactNode }
type Anchor = { element: HTMLElement; top: number }

// Measure before React inserts the banner or changes earlier turns. Doing this
// at commit time avoids scanning the transcript on every scroll or live delta.
class WarningAnchor extends Component<AnchorProps, {}, Anchor | null> {
  getSnapshotBeforeUpdate(previous: AnchorProps) {
    const article = this.props.article.current
    if (!article || previous.notices === this.props.notices) return null
    const { top, bottom } = article.getBoundingClientRect()
    for (const element of article.querySelectorAll<HTMLElement>("section, .warning-detail, .inline-request")) {
      const rect = element.getBoundingClientRect()
      if (rect.bottom <= top) continue
      // An insertion inside a turn can move the prompt without moving its section.
      for (const child of element.querySelectorAll<HTMLElement>(".warning-detail, .inline-request")) {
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

function Transcript({ workspace, target, snapshot, covered }: ConversationProps & { snapshot: Snapshot }) {
  const { turns, runtime } = snapshot
  const online = workspace.connection === "connected"
  const pending = snapshot.pending.filter(p => sameTarget(p, target) && p.generation === runtime.generation)
  const notices = snapshot.notices.filter(n => sameTarget(n.target, target))
  const unread = unreadTurnId(snapshot, target)
  const marker = online && !covered && turns.items.some(t => t.id === unread && t.state === "completed") ? unread : undefined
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
    if (saved && turns.next !== saved.cursor) {
      if (saved.element.isConnected) el.scrollTop += saved.element.getBoundingClientRect().top - saved.top
      anchor.current = null
    } else if (following.current) el.scrollTop = el.scrollHeight
  }, [turns, snapshot.pending])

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
    try { await request("/api/answers", { method: "POST", body: JSON.stringify({ key, decision }) }) }
    catch (e) {
      if (!(e instanceof ApiError && e.status === 400)) {
        setDelivery({ token: key.token, message: e instanceof ApiError && e.status === 409
          ? "Request expired or already answered." : "Delivery uncertain. Check the conversation." })
        workspace.refresh()
      }
      throw e
    }
  }
  function prompt(p: RequestProps["request"]) {
    const fileSummary = p.kind === "file" ? turns.items.find(turn => turn.id === p.turnId)?.items
      .find(item => item.type === "fileChange" && item.id === p.scope.itemId)?.text : undefined
    return <fieldset key={p.token} id={"request-" + p.token} tabIndex={-1} className="inline-request" disabled={!online || covered}>
      <RequestForm enabled={online && !covered} request={p} onAnswer={answer} fileSummary={fileSummary} />
    </fieldset>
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
        const questions = pending.filter(p => p.turnId === turn.id)
        return <section key={turn.id}>
          <TurnContent turn={turn} waiting={!!questions.length} refresh={workspace.refresh} />
          {turn.id === marker && <div ref={read} className="result-end" />}
          {notices.filter(n => n.turnId === turn.id).map(detail)}
          {questions.map(prompt)}
        </section>
      })}
      {pending.filter(p => !turns.items.some(t => t.id === p.turnId)).map(prompt)}
      {delivery && !pending.some(p => p.token === delivery.token) && <p role="status">{delivery.message}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </article>
  return <WarningAnchor article={article} notices={snapshot.notices}>
    <WarningBanner notices={notices} workspace={workspace} />
    {transcript}
  </WarningAnchor>
}
