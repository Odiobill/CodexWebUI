import { ArtifactLink } from "./ArtifactLink"
import { createContext, useCallback, useLayoutEffect, useRef, useState } from "react"
import { Maximize2, Minimize2, X } from "lucide-react"
import { previewLimit, type PreviewMarker, type PreviewRequest } from "../shared/preview"
import { ApiError, request } from "./client"

type Activation = { key: string; expanded: boolean; html?: string; error?: string; id: string }
export function usePreview(available: boolean, generation?: string | null) {
  const [active, setActive] = useState<Activation>()
  const pending = useRef<AbortController | null>(null)
  const owner = useRef<string>(undefined)
  const close = useCallback(() => {
    pending.current?.abort()
    owner.current = undefined
    pending.current = null
    setActive(undefined)
  }, [])
  useLayoutEffect(() => {
    if (!available) close()
    return close
  }, [available, generation, close])

  async function open(input: PreviewRequest, marker: PreviewMarker, expanded: boolean) {
    if (!available) return
    close()
    const handle = pending.current = new AbortController()
    const initial = { key: JSON.stringify([input, marker]), expanded, id: crypto.randomUUID() }
    owner.current = initial.key
    setActive(initial)
    try {
      const result = await request<{ html: string }>("/api/previews/open", { method: "POST",
        body: JSON.stringify(input), signal: AbortSignal.any([handle.signal, AbortSignal.timeout(20000)]) })
      if (typeof result.html !== "string" || !crypto.subtle) throw new Error()
      const bytes = new TextEncoder().encode(result.html)
      if (bytes.length > previewLimit) throw new Error()
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
      const digest = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("")
      if (digest !== marker.sha256) throw new ApiError(409, "changed", "", false)
      if (!handle.signal.aborted) setActive(current => current && { ...current, html: result.html })
    } catch (e) {
      if (!handle.signal.aborted) setActive({ ...initial, expanded: false, error:
        e instanceof ApiError && e.code === "changed" ? "Preview changed. Ask for a new revision."
          : e instanceof ApiError && e.code === "oversized" ? "Preview exceeds 5 MiB."
          : e instanceof ApiError && e.code === "invalid" ? "Invalid preview." : "Preview unavailable." })
    }
  }
  function toggle() { setActive(value => value && { ...value, expanded: !value.expanded }) }
  const release = useCallback((key: string) => { if (owner.current === key) close() }, [close])
  return { release, active, expanded: !!active?.expanded, available, open, close, toggle }
}
export type PreviewController = ReturnType<typeof usePreview>
export const PreviewScope = createContext<PreviewController | null>(null)

export function Frame({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    const element = frame.current!
    const challenge = crypto.randomUUID()
    let started = false
    function cleanup() {
      clearTimeout(timer)
      window.removeEventListener("message", ready)
      element.removeEventListener("load", start)
    }
    function ready(event: MessageEvent) {
      if (!started || !element.isConnected || event.source !== element.contentWindow || event.origin !== "null" ||
        event.data?.type !== "preview-ready" || event.data.challenge !== challenge || event.ports.length !== 1) return
      cleanup()
      const port = event.ports[0]
      port.postMessage(html)
      port.close()
    }
    function start() {
      if (started) return
      started = true
      element.contentWindow?.postMessage({ type: "preview-init", challenge }, "*")
    }
    const timer = window.setTimeout(() => { cleanup(); setFailed(true) }, 10000)
    window.addEventListener("message", ready)
    element.addEventListener("load", start)
    element.src = "/preview-shell"
    return cleanup
  }, [html])
  return failed ? <p role="status">Preview unavailable.</p> :
    <iframe ref={frame} title="Isolated preview" sandbox="allow-scripts" referrerPolicy="no-referrer" />
}

export function PreviewCard({ input, marker, controller, text }: {
  text: string
  input: PreviewRequest; marker: PreviewMarker; controller: PreviewController
}) {
  const key = JSON.stringify([input, marker])
  const active = controller.active?.key === key ? controller.active : undefined
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const expand = useRef<HTMLButtonElement>(null)
  const fromExpand = useRef(false)
  const restore = useRef(false)
  const { close, release } = controller
  useLayoutEffect(() => {
    if (!active) {
      if (restore.current) (fromExpand.current ? expand : opener).current?.focus()
      restore.current = false
      return
    }
    const panel = dialog.current!
    if (panel.open) panel.close()
    if (active.expanded) panel.showModal()
    else panel.show()
    panel.querySelector("button")?.focus({ preventScroll: true })
  }, [active?.expanded, active?.id])
  useLayoutEffect(() => {
    if (active) return () => release(key)
  }, [!!active, key, release, text])
  const dismiss = () => { restore.current = true; close() }
  if (!active) return <div className="preview-card">
    <strong>{marker.title}</strong>
    <p>Only open previews you trust. Scripts can run and the frame can navigate away.</p>
    <button className="primary" ref={opener} disabled={!controller.available}
      onClick={() => { fromExpand.current = false; void controller.open(input, marker, false) }}>Open preview</button>
    <button ref={expand} disabled={!controller.available} onClick={() => { fromExpand.current = true; void controller.open(input, marker, true) }}>
      <Maximize2 size={15} />Expand preview</button>
    <ArtifactLink input={{ ...input, kind: "preview" }} target={JSON.stringify(marker)}>Open in new tab</ArtifactLink>
  </div>
  return <dialog ref={dialog} className={"preview-card" + (active.expanded ? " expanded" : "")}
    aria-label={marker.title} onCancel={e => { e.preventDefault(); dismiss() }}>
    <div className="row">
      <strong className="fill cut">{marker.title}</strong>
      {!active.error && <button aria-label={active.expanded ? "Restore preview" : "Expand preview"} onClick={controller.toggle}>
        {active.expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>}
      <button aria-label="Close preview" onClick={dismiss}><X size={18} />Close</button>
    </div>
    <small>Isolated preview · Close to return to work</small>
    {active.html !== undefined ? <Frame key={active.id} html={active.html} /> : <p role="status">{active.error || "Checking preview…"}</p>}
  </dialog>
}
