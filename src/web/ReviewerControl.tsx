import { useId } from "react"
import { resolveReviewer, type Preference, type Reviewer, type ReviewerState } from "../shared/reviewer"

type ReviewerProps = {
  state: ReviewerState
  global?: Preference
  ready: boolean
  active: boolean
  saving: boolean
  onChange(choice: Reviewer | null): Promise<void>
}

export function ReviewerControl({ state, global, ready, active, saving, onChange }: ReviewerProps) {
  const hint = useId()
  const override = global ? resolveReviewer(state, global) : state.choice
  const value = override ?? (global && state.observed)
  const restricted = state.availability === "restricted"
  const unsupported = state.availability === "unsupported"
  const detail = restricted ? "Restricted by policy" : unsupported ? "Reviewer unsupported"
    : !ready ? "Reviewer unavailable" : saving ? "Saving…"
    : !state.choice && !global ? "Reviewer unavailable"
    : !state.choice && global?.choice ? "Using Settings default"
    : !state.choice ? "Using Codex default" : "Applies to the next turn"
  return <div className="reviewer">
    <label>
      <input type="checkbox" ref={input => { if (input) input.indeterminate = !value }}
        checked={value === "auto_review"} aria-describedby={hint}
        disabled={!ready || saving || restricted || unsupported}
        onChange={() => void onChange(value === "auto_review" ? "user" : "auto_review")} />
      Approve for me
    </label>
    <small id={hint}>{detail}
      {active && override && state.observed !== override &&
        (state.observed ? " · Last reported by Codex: " + (state.observed === "user" ? "manual" : "automatic") : " · Current turn unchanged")}
      <span className="reviewer-help"> Codex can review eligible actions automatically and may still ask you.</span>
    </small>
    {state.choice && <button type="button" disabled={!ready || saving}
      onClick={() => void onChange(null)}>{global?.choice ? "Use Settings default" : "Use Codex default"}</button>}
  </div>
}
