import { useLayoutEffect, useState } from "react"
import { ChevronDown, ChevronUp, CircleHelp } from "lucide-react"
import type { Pending } from "../shared/events"
import { RequestForm, type RequestProps } from "./RequestForm"

export type RequestGroupProps = Omit<RequestProps, "request" | "fileSummary"> & {
  requests: Pending[]
  focusToken?: string
  displayLabel?(request: Pending): string
  summaryFor(request: Pending): string | undefined
}

export function RequestGroup({ requests, focusToken, summaryFor, displayLabel, onAnswer, enabled = true }: RequestGroupProps) {
  const [selected, select] = useState<string | null>(requests[0]?.token ?? null)
  const [previousFocus, setPreviousFocus] = useState<string>()
  const open = selected === null || requests.some(p => p.token === selected) ? selected : requests[0]?.token
  const requested = enabled ? focusToken : undefined
  if (requested !== previousFocus) {
    setPreviousFocus(requested)
    if (requested && requests.some(p => p.token === requested)) select(requested)
  } else if (open !== selected) select(open ?? null)
  useLayoutEffect(() => {
    if (!focusToken || !enabled) return
    const card = document.getElementById("request-" + focusToken)
    if (!card) return
    card.focus({ preventScroll: true })
    card.scrollIntoView?.({ block: "center" })
  }, [focusToken, enabled])
  return <div className="request-group">
    <strong className="row waiting"><CircleHelp size={17} />{requests.length} request{requests.length === 1 ? "" : "s"} awaiting your input</strong>
    {requests.map((p, index) => {
      const label = displayLabel?.(p) ?? p.source?.label ?? "Main task"
      const expanded = open === p.token
      return <div key={p.token} id={"request-" + p.token} tabIndex={-1} className="inline-request">
        <button type="button" aria-expanded={expanded} className="request-toggle"
          onClick={() => select(expanded ? null : p.token)}>
          <span className="fill"><strong>{label}</strong>{p.source?.via && " via " + p.source.via}
            <small>{p.source?.task || p.kind} · {index + 1} of {requests.length}</small></span>
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        <div hidden={!expanded}>
          <RequestForm workerLabel={p.source && label} enabled={enabled && expanded} request={p} onAnswer={onAnswer} fileSummary={summaryFor(p)} />
        </div>
      </div>
    })}
  </div>
}
