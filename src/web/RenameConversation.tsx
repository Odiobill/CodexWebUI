import { useEffect, useRef, useState } from "react"
import { renameResult, type NameState } from "../shared/names"
import { ApiError, request } from "./client"
import { Modal } from "./ProjectDialog"

type RenameProps = { value: NameState, ready: boolean, close(): void, refresh(): void }

export function RenameConversation({ value, ready, close, refresh }: RenameProps) {
  const [name, setName] = useState(value.title)
  const [initial] = useState(value.nativeName)
  const [conflict, setConflict] = useState<NameState>()
  const [changed, setChanged] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const flight = useRef<AbortController>(undefined)
  useEffect(() => () => flight.current?.abort(), [])
  useEffect(() => {
    setConflict(undefined)
    if (value.nativeName !== initial) setChanged(true)
  }, [value.nativeName, initial])
  const latest = conflict ?? value
  const review = changed || !!conflict || initial !== value.nativeName || !!error
  const disabled = !ready || !name.trim() || busy
  async function save() {
    if (disabled || flight.current) return
    const { projectId, threadId, nativeName: expectedName } = latest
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
      setConflict(result.current)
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
    </div>}
    <label>{review ? "Your title" : "Title"}
      <input value={name} disabled={busy} onChange={event => setName(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.repeat && !review) {
            event.preventDefault()
            void save()
          }
        }} />
    </label>
    <div className="row actions">
      <button onClick={close}>{review ? "Keep current" : "Cancel"}</button>
      <button className="primary" disabled={disabled} onClick={save}>{review ? "Save my title" : "Save"}</button>
    </div>
  </Modal>
}
