import { useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { Check, ChevronDown } from "lucide-react"
import { resolveReviewer, type Preference, type Reviewer, type ReviewerState } from "../shared/reviewer"

type ReviewerProps = {
  state: ReviewerState
  global?: Preference
  ready: boolean
  active: boolean
  saving: boolean
  onChange(choice: Reviewer | null): Promise<void>
}

export const reviewerLabel = (choice: Reviewer | null) =>
  choice === "user" ? "Ask for approval" : choice === "auto_review" ? "Approve for me" : "Use Codex default"

export function ReviewerControl({ state, global, ready, active, saving, onChange }: ReviewerProps) {
  const hint = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const override = global ? resolveReviewer(state, global) : state.choice
  const value = override ?? (global && state.observed)
  const restricted = state.availability === "restricted" || state.availability === "unsupported"
  const status = !ready || !global ? "Reviewer unavailable" : saving ? "Saving…"
    : state.availability === "restricted" ? "Restricted by policy" : restricted ? "Reviewer unsupported" : ""
  const disabled = !ready || !global || saving || (restricted && !state.choice)
  const inherited = global ? reviewerLabel(global.choice) : "Unavailable"

  useLayoutEffect(() => {
    if (disabled) setOpen(false)
    if (!open || !trigger.current || !menu.current) return
    const rect = trigger.current.getBoundingClientRect()
    menu.current.style.right = Math.max(8, innerWidth - rect.right) + "px"
    menu.current.style.bottom = Math.max(0, innerHeight - rect.top) + "px"
    menu.current.querySelector<HTMLButtonElement>('button[aria-checked="true"]:enabled')?.focus()
    if (!menu.current.contains(document.activeElement)) menu.current.querySelector<HTMLButtonElement>("button:enabled")?.focus()
  }, [open, disabled])
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (event.target instanceof Node && (menu.current?.contains(event.target) || trigger.current?.contains(event.target))) return
      setOpen(false)
    }
    document.addEventListener("pointerdown", outside)
    document.addEventListener("focusin", outside)
    window.addEventListener("resize", outside)
    return () => {
      document.removeEventListener("pointerdown", outside)
      document.removeEventListener("focusin", outside)
      window.removeEventListener("resize", outside)
    }
  }, [open])

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <>
    <div className="reviewer">
      <label>
        <input type="checkbox" ref={input => { if (input) input.indeterminate = !value }}
          checked={value === "auto_review"} aria-describedby={hint}
          disabled={disabled || restricted}
          onChange={() => void onChange(value === "auto_review" ? "user" : "auto_review")} />
        Approve for me
      </label>
      <span hidden id={hint}>{status} Next turn · {state.choice ? "Explicit choice" : "Settings default"} · {override
        ? reviewerLabel(override) : "Codex default"}{!override && (value ? " · " + reviewerLabel(value) : " · Unknown")}
        {active && " · Active work keeps its current reviewer"}
        {active && state.observed && " · Last reported by Codex: " + (state.observed === "user" ? "manual" : "automatic")}
        {" "}Codex may still ask you about individual actions.
      </span>
      <button ref={trigger} type="button" aria-label="Approval choices" aria-haspopup="menu" aria-expanded={open}
        disabled={disabled} onClick={() => setOpen(!open)}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen(true) }
        }}><ChevronDown size={16} /></button>
      {open && <div ref={menu} role="menu" aria-label="Approval choices" onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); close(); return }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"))
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 : null
        if (next !== null) { event.preventDefault(); items.at(next % items.length)?.focus() }
      }}>
        {([null, "user", "auto_review"] as const).map(choice =>
          <button key={choice ?? "default"} type="button" role="menuitemradio" aria-checked={choice === state.choice}
            disabled={restricted && !!choice} tabIndex={-1} onClick={() => {
              close()
              if (choice !== state.choice) void onChange(choice)
            }}>
            <Check size={16} aria-hidden />
            {choice ? reviewerLabel(choice) : <span>Use Settings default<small>{inherited}</small></span>}
          </button>)}
      </div>}
    </div>
    {status ? <div className="delivery picker-note" role="status">{status}</div>
      : active && override && state.observed !== override && <div className="delivery picker-note" role="status">
        Current turn unchanged · Next turn · {reviewerLabel(override)}
      </div>}
  </>
}
