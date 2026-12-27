import { useEffect, useRef, useState, type ReactNode } from "react"
import { previewSchema, type Preview, type Project } from "../shared/api"
import { message, request } from "./client"

export function Modal({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector("input")?.focus()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); close() }}
    onClick={e => { if (e.target === e.currentTarget) close() }}>
    <div className="modal">
      <h2>{title}</h2>
      {children}
    </div>
  </dialog>
}

type Mode = "Add project" | "Rename project" | "Remove project" | "Reconnect directory"
type Props = {
  project?: Project
  enabled: boolean
  close(): void
  saved(openProjectId?: string): void
}

export function ProjectDialog({ project, enabled, close, saved }: Props) {
  const [mode, setMode] = useState<Mode>()
  const [name, setName] = useState(project?.name ?? "")
  const [path, setPath] = useState(project?.path ?? "")
  const [create, setCreate] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  if (project && !mode) return <Modal title={project.name} close={close}>
    <p className="path">{project.path}</p>
    <div className="options">
      {!project.available && <button onClick={() => setMode("Reconnect directory")}>Reconnect directory</button>}
      <button onClick={() => setMode("Rename project")}>Rename project</button>
      <button onClick={() => setMode("Remove project")}>Remove project</button>
      <button onClick={close}>Cancel</button>
    </div>
  </Modal>

  const removing = mode === "Remove project"
  const renaming = mode === "Rename project"
  const directory = !removing && !renaming
  const label = removing ? "Confirm removal" : renaming ? "Save name" : !preview ? "Preview directory"
    : project ? "Confirm reconnection" : create ? "Create and add project" : "Confirm project"

  async function submit() {
    if (busy || !enabled) return
    setBusy(true)
    setError("")
    const endpoint = project ? "/api/projects/" + encodeURIComponent(project.id) : "/api/projects"
    try {
      if (directory && !preview) {
        setPreview(previewSchema.parse(await request("/api/projects/preview", {
          method: "POST", body: JSON.stringify({ path, create }),
        })))
      } else if (removing || renaming) {
        await request(endpoint, removing ? { method: "DELETE" } : { method: "PATCH", body: JSON.stringify({ name }) })
        saved()
      } else {
        const result = await request<Project>(endpoint + (project ? "/reconnect" : ""), {
          method: "POST", body: JSON.stringify(project ? { preview } : { name, preview }),
        })
        saved(result.id)
      }
    } catch (e) {
      setError(message(e))
      setPreview(undefined)
    } finally { setBusy(false) }
  }

  return <Modal title={mode ?? "Add project"} close={() => { if (!busy) close() }}>
    <form onSubmit={event => { event.preventDefault(); void submit() }}>
      {removing && <p>Remove {name} from the project list? The directory and Codex history stay intact.
        Register the directory again to restore access.</p>}
      {(!project || renaming) && <label>Display name
        <input required disabled={busy} value={name} onChange={event => setName(event.target.value)} placeholder="My project" />
      </label>}
      {directory && (preview ? <>
        <p>{create ? "Create this directory" : "Use this directory"} on {location.hostname}?</p>
        <p className="path">{preview.path}</p>
      </> : <>
        {project && <p>The original directory is unavailable or has changed. Check its location before reconnecting.</p>}
        <label>Project directory
          <input required disabled={busy} value={path} onChange={event => setPath(event.target.value)} placeholder="~/projects/my-project" />
        </label>
        <label className="row"><input type="checkbox" checked={create} disabled={busy}
          onChange={event => setCreate(event.target.checked)} />Create directory</label>
      </>)}
      {error && <p role="alert">{error}</p>}
      {!enabled && <p role="status">Reconnect before making changes.</p>}
      <div className="row actions">
        {preview && <button type="button" disabled={busy} onClick={() => setPreview(undefined)}>Edit</button>}
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button className="primary" disabled={busy || !enabled || !name.trim()}>{label}</button>
      </div>
    </form>
  </Modal>
}
