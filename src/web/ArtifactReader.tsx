import { useLayoutEffect, useRef, useState } from "react"
import { Download, FileText, ZoomIn, ZoomOut } from "lucide-react"
import { artifactOpen, artifactView, type ArtifactView } from "../shared/artifacts"
import { AssistantMarkdown, CopyButton } from "./AssistantMarkdown"
import { ApiError, message, request } from "./client"
import { Frame } from "./Preview"

export function ArtifactReader({ id }: { id: string }): React.JSX.Element {
  const api = "/api/artifacts/" + id
  const [attempt, retry] = useState(0)
  const [view, setView] = useState<ArtifactView>()
  const [failure, setFailure] = useState<{ text: string; retryable: boolean }>()
  const [source, setSource] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [opening, setOpening] = useState(false)
  const [html, setHtml] = useState<string>()
  const pending = useRef<AbortController>(undefined)

  async function read(open: boolean) {
    pending.current?.abort()
    const { signal } = pending.current = new AbortController()
    setOpening(open)
    setFailure(undefined)
    try {
      const result = await request<unknown>(open ? api + "/open" : api, {
        method: open ? "POST" : "GET", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      })
      if (signal.aborted) return
      if (open) setHtml(artifactOpen.parse(result).html)
      else setView(artifactView.parse(result))
    } catch (error) {
      if (!signal.aborted) setFailure({ text: message(error), retryable: !(error instanceof ApiError) || error.retryable })
    } finally {
      if (!signal.aborted) setOpening(false)
    }
  }

  useLayoutEffect(() => {
    setView(undefined)
    setHtml(undefined)
    setSource(false)
    setZoom(100)
    void read(false)
    return () => pending.current?.abort()
  }, [api, attempt])

  if (failure) return <main className="empty">
    <p role="alert">{failure.text}</p>
    {failure.retryable && <button className="primary" onClick={() => retry(attempt + 1)}>Retry</button>}
  </main>
  if (!view) return <main className="empty" role="status">Loading artifact…</main>

  return <main className="artifact-reader">
    <header className="row">
      <div className="row fill">
        <span className="logo"><FileText size={18} /></span>
        <div className="fill">
          <h1 className="cut" title={view.name}>{view.name}</h1>
          <small>{view.kind === "preview" ? "Fixed revision" : "Latest file"}</small>
        </div>
      </div>
      <div className="row artifact-actions">
        {view.kind === "markdown" && <button onClick={() => setSource(!source)}>{source ? "Rendered" : "Source"}</button>}
        <CopyButton label="Copy link" text={location.origin + "/artifacts/" + id} />
        <a className="primary row" href={api + "/download"} download><Download size={16} />Download</a>
      </div>
    </header>
    {(view.kind === "markdown" || view.kind === "text") && <article><div>
      {view.kind === "markdown" && !source ? <AssistantMarkdown text={view.text} /> : <pre>{view.text}</pre>}
    </div></article>}
    {view.kind === "image" && <>
      <div className="row artifact-zoom">
        <button aria-label="Zoom out" disabled={zoom <= 25} onClick={() => setZoom(zoom - 25)}><ZoomOut /></button>
        <output>{zoom}%</output>
        <button aria-label="Zoom in" disabled={zoom >= 400} onClick={() => setZoom(zoom + 25)}><ZoomIn /></button>
      </div>
      <div className="artifact-image" role="region" aria-label={view.name} tabIndex={0}><img alt={view.name} src={view.dataUrl} style={{ width: zoom + "%" }} /></div>
    </>}
    {view.kind === "download" && <div className="empty">Download this file to open it on your device.</div>}
    {view.kind === "preview" && (html !== undefined ? <Frame html={html} /> :
      <div className="empty">
        <p>Only open previews you trust. Scripts can run and the frame can navigate away.</p>
        <button className="primary" disabled={opening} onClick={() => void read(true)}>
          {opening ? "Checking preview…" : "Open preview"}
        </button>
      </div>)}
  </main>
}
