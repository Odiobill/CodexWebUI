import { useEffect, useEffectEvent, useRef, useState } from "react"
import { ChevronDown, Gauge } from "lucide-react"
import { modelOptionsSchema, type Choice, type ModelOptions } from "../shared/api"
import type { Snapshot } from "../shared/events"
import { message, request } from "./client"

type PickerProps = {
  projectId: string
  threadId?: string
  ready: boolean
  busy: boolean
  update: Snapshot["choiceChange"]
  local?: Choice
  select(choice?: Choice): void
  onDefaultReviewer?(value: ModelOptions["defaultReviewer"], unsupported?: boolean): void
  saving(pending: boolean): void
}

const label = (effort: string) => effort === "xhigh" ? "Extra high" : effort[0].toUpperCase() + effort.slice(1)

export function ModelPicker({ projectId, threadId, ready, busy, update, local, select, saving, onDefaultReviewer }: PickerProps) {
  const [options, setOptions] = useState<ModelOptions>()
  const [discoveryFailed, setDiscoveryFailed] = useState(false)
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  const [unavailable, setUnavailable] = useState(false)
  const version = useRef(0)

  // The previous controls remain usable while reconnecting. Validate the
  // selection at response time, including edits made during the request.
  const checkSelection = useEffectEvent((next: ModelOptions) => {
    if (!threadId) onDefaultReviewer?.(next.defaultReviewer, next.unsupportedReviewer)
    if (local && !next.models.some(m => m.model === local.model && m.efforts.includes(local.effort))) {
      select()
      setUnavailable(true)
    }
  })

  useEffect(() => {
    if (!ready) return
    const id = ++version.current
    const abort = new AbortController()
    const query = new URLSearchParams({ projectId })
    if (threadId) query.set("threadId", threadId)
    void request("/api/models?" + query, { signal: abort.signal }).then(data => {
      if (abort.signal.aborted || id !== version.current) return
      const next = modelOptionsSchema.parse(data)
      setOptions(next)
      setDiscoveryFailed(false)
      setError("")
      checkSelection(next)
    }).catch(() => {
      if (abort.signal.aborted || id !== version.current) return
      if (!threadId) onDefaultReviewer?.(null)
      setOptions(undefined)
      setDiscoveryFailed(true)
    })
    return () => abort.abort()
  }, [projectId, threadId, update, ready, retry])

  async function change(choice: Choice) {
    setError("")
    setUnavailable(false)
    if (!threadId) { select(choice); return }
    const id = ++version.current
    saving(true)
    try {
      const updated = modelOptionsSchema.parse(await request("/api/choice", {
        method: "PUT", body: JSON.stringify({ projectId, threadId, choice }), signal: AbortSignal.timeout(30000),
      }))
      if (id === version.current) setOptions(updated)
    } catch (e) {
      if (id === version.current) setError(message(e))
    } finally { saving(false) }
  }

  const problem = discoveryFailed && local ? "Could not check the selected model." : error
  const alert = problem && <div className="delivery picker-note" role="alert">{problem}{" "}
    <button disabled={!ready || busy} onClick={() => setRetry(retry + 1)}>Refresh models</button>
  </div>
  if (!options) return alert || null
  const { model, effort } = local ?? options.effective
  const current = options.models.find(row => row.model === model)
  if (!current) return null

  return <>
    <div className="row model-controls">
      <label className="choose">
        <span className="cut">{current.name}</span><ChevronDown size={14} />
        <select aria-label="Model" value={model} disabled={!ready || busy} onChange={event => {
          const next = options.models.find(row => row.model === event.target.value)!
          void change({ model: next.model, effort: next.efforts.includes(effort) ? effort : next.defaultEffort })
        }}>
          {options.models.map(row => <option value={row.model} key={row.model}>{row.name}</option>)}
        </select>
      </label>
      <label className="choose">
        <Gauge size={16} /><span className="cut">{label(effort)}</span><ChevronDown size={14} />
        <select aria-label="Reasoning effort" value={effort} disabled={!ready || busy}
          onChange={event => void change({ model, effort: event.target.value })}>
          {current.efforts.map(value => <option value={value} key={value}>{label(value)}</option>)}
        </select>
      </label>
    </div>
    {alert || (!local && (unavailable || options.fallback || update?.fallback) && <div className="delivery picker-note" role="status">
        Previous selection unavailable. Using {current.name} with {label(effort)} effort.
      </div>)}
  </>
}
