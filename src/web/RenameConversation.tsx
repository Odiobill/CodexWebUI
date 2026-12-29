import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { renameResult, type NameState } from "../shared/names"
import { ApiError, cancelTitle, request, suggestTitle } from "./client"
import { Modal } from "./ProjectDialog"

type RenameProps = {
  value: NameState
  ready: boolean
  titlesAvailable: boolean
  source?: string
  generationBlocked?: string
  close(): void
  refresh(): void
}

const explanations = {
  abstained: "Not enough context to suggest a title.",
  unavailable: "Title generation is unavailable on this Codex connection. You can still type a title.",
  busy: "Title generation is busy. Try again when work finishes.",
  stale: "The conversation changed. Review it before trying again.",
}

export function RenameConversation({ value, ready, titlesAvailable, source, generationBlocked, close, refresh }: RenameProps) {
  const [name, setName] = useState(value.title)
  const [initial, setInitial] = useState(value.nativeName)
  const nameRevision = useRef(0)
  const [conflict, setConflict] = useState<NameState>()
  const [changed, setChanged] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const flight = useRef<AbortController>(undefined)
  useEffect(() => () => flight.current?.abort(), [])
  const [generating, setGenerating] = useState(false)
  const [generated, setGenerated] = useState(false)
  const [undo, setUndo] = useState<string>()
  const [notice, setNotice] = useState("")
  const pending = useRef<() => void>(undefined)
  const blocked = !ready ? "Reconnect to generate a title."
    : !titlesAvailable ? explanations.unavailable : generationBlocked
  // Invalidate the local result synchronously, even if cancellation never reaches Codex.
  useLayoutEffect(() => {
    setGenerating(false)
    setNotice("")
    return () => pending.current?.()
  }, [value.nativeName, blocked, source])
  useLayoutEffect(() => {
    nameRevision.current++
    setConflict(undefined)
    if (value.nativeName !== initial) setChanged(true)
  }, [value.nativeName])
  const latest = conflict ?? value
  const review = changed || latest.nativeName !== initial || !!error
  const disabled = !ready || !name.trim() || busy
  function stop() {
    pending.current?.()
    setGenerating(false)
    setNotice("")
  }
  async function generate() {
    if (blocked || busy || pending.current) return
    const id = crypto.randomUUID()
    const controller = new AbortController()
    pending.current = () => {
      pending.current = undefined
      controller.abort()
      void cancelTitle(latest, id).catch(() => {})
    }
    setGenerating(true)
    setNotice("")
    try {
      const result = await suggestTitle(latest, latest.nativeName, id, controller.signal)
      if (controller.signal.aborted) return
      if (result.status === "suggested") {
        setUndo(name)
        setName(result.title)
        setGenerated(true)
        setNotice("Edit the suggestion or save it.")
      } else {
        setNotice(explanations[result.status])
        if (result.status === "stale") refresh()
      }
    } catch {
      if (!controller.signal.aborted) {
        stop()
        setNotice("Couldn’t generate a title. Your edit is unchanged.")
      }
    } finally {
      if (!controller.signal.aborted) {
        pending.current = undefined
        setGenerating(false)
      }
    }
  }
  function useNewer() {
    stop()
    setName(latest.title)
    setInitial(latest.nativeName)
    setChanged(false)
    setError("")
    setUndo(undefined)
  }
  async function save() {
    if (disabled || flight.current) return
    stop()
    const { projectId, threadId, nativeName: expectedName } = latest
    const revision = nameRevision.current
    const controller = flight.current = new AbortController()
    setBusy(true)
    try {
      const result = renameResult.parse(await request("/api/threads/rename", {
        method: "POST", body: JSON.stringify({ projectId, threadId, expectedName, name: name.trim() }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      }))
      if (controller.signal.aborted) return
      if (result.status === "saved") { close(); return }
      setChanged(true)
      // A newer live rename may have arrived while this response was in transit.
      if (revision === nameRevision.current) setConflict(result.current)
      if (result.status === "conflict") { setError(""); return }
    } catch (e) {
      if (controller.signal.aborted) return
      if (e instanceof ApiError && e.status < 500) { setError(e.message); return }
    } finally { flight.current = undefined; setBusy(false) }
    setError("Delivery uncertain. Check the current title before saving again.")
    refresh()
  }
  return <Modal title="Rename conversation" close={close}>
    {review && <div className="warning rename-review" role="status">
      {error || "The title changed while you were editing."}
      <div>Current title</div><strong>{latest.title}</strong>
      <div><button disabled={busy} onClick={useNewer}>Use newer name</button></div>
    </div>}
    <label>{review ? "Your title" : "Title"}
      <input value={name} disabled={busy} onChange={event => { stop(); setName(event.target.value) }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.repeat && !review) {
            event.preventDefault()
            void save()
          }
        }} />
    </label>
    <div className="row title-tools">
      {generating ? <button onClick={stop}>Cancel generation</button>
        : <button disabled={busy || !!blocked} onClick={generate}>{generated ? "Regenerate" : "Generate title"}</button>}
      {undo !== undefined && <button disabled={busy} onClick={() => {
        stop()
        setName(undo)
        setUndo(undefined)
      }}>Undo</button>}
    </div>
    <div className="title-note" role="status">{blocked || (generating ? "Generating…" : notice ||
      "Experimental. Generating a title uses conversation context and may count toward your usage limits. Tools or hooks may run. Check for private details before saving.")}</div>
    <div className="row actions">
      <button onClick={close}>Cancel</button>
      <button className="primary" disabled={disabled} onClick={save}>{review ? "Save over newer name" : "Save"}</button>
    </div>
  </Modal>
}
