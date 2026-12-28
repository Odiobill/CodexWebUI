import { useState } from "react"
import type { CommandSelection } from "../shared/command-approval.js"
import type { Pending } from "../shared/events.js"

type Command = Extract<Pending, { kind: "command" }>
type Option = Command["options"][number]

// Escape literal backslashes too, so a typed escape never looks like a control.
function visible(value: string) {
  return escapeFormatting(value.replaceAll("\\", "\\\\"))
}

function escapeFormatting(value: string) {
  return value.replace(/[\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]/gu,
    char => char.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join(""))
}

function label(option: Option) {
  switch (option.kind) {
    case "accept": return "Allow once"
    case "acceptForSession": return "Allow for this session"
    case "decline": return "Decline and continue"
    case "cancel": return "Cancel and stop this turn"
    case "network": return `Review ${option.action} rule for ${visible(option.host)}`
    case "exec": {
      const prefix = option.prefix.length === 1 ? `“${visible(option.prefix[0])}”` : escapeFormatting(JSON.stringify(option.prefix))
      return "Allow and save a rule for commands starting with " + prefix
    }
  }
}

export function CommandApproval({ request, enabled, submit, workerLabel }: {
  request: Command
  workerLabel?: string
  enabled: boolean
  submit: (choice: CommandSelection) => void
}): React.JSX.Element {
  const { scope, options } = request
  const network = scope.networkApprovalContext
  const [review, setReview] = useState<{ request: Command; index: number }>()
  const current = enabled && review?.request === request ? review : undefined
  if (review && !current) setReview(undefined)
  const rule = current && options[current.index]

  return <>
    {scope.reason != null && <p>{visible(scope.reason)}</p>}
    {network && <div>Network · {network.protocol} · {visible(network.host)}</div>}
    {scope.command != null && <pre>{visible(scope.command)}</pre>}
    {scope.cwd != null && <div>Directory · {visible(scope.cwd)}</div>}
    {scope.environmentId != null && <div>Environment · {visible(scope.environmentId)}</div>}
    {scope.additionalPermissions && <>
      <strong>Additional permissions</strong>
      <pre>{JSON.stringify(scope.additionalPermissions, null, 2).split("\n").map(escapeFormatting).join("\n")}</pre>
    </>}
    {current && rule && (rule.kind === "exec" || rule.kind === "network") ?
      <div className="rule-review" onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          setReview(undefined)
        }
      }}>
        {workerLabel && <p>Requested by {workerLabel}</p>}
        {rule.kind === "exec" ? <>
          <strong>Save this command prefix?</strong>
          <pre>{escapeFormatting(JSON.stringify(rule.prefix))}</pre>
          <p>Future commands starting with these arguments may run without another prompt.</p>
        </> : <>
          <strong>Save a persistent {rule.action} rule?</strong>
          <pre>{escapeFormatting(JSON.stringify(rule.host))}</pre>
          <p>Future connections to this host may be {rule.action === "allow" ? "allowed" : "denied"} without another prompt.</p>
        </>}
        <div className="row actions">
          <button type="button" autoFocus onClick={() => setReview(undefined)}>Back</button>
          <button type="button" className="primary" onClick={() => {
            setReview(undefined)
            submit({ action: "command", index: current.index, confirmed: true })
          }}>{rule.kind === "exec" ? "Allow and save" : `Save ${rule.action} rule`}</button>
        </div>
      </div> : <>
        {options.some(option => option.kind === "acceptForSession") && <small>
          Allowing for this session may let {network ? "matching connections to this host" : "matching commands"} proceed without another prompt during this session.
        </small>}
        <div className="row actions">
          {options.map((option, index) => <button key={index} type="button" disabled={!enabled}
            className={option.kind === "accept" ? "primary" : ""} onClick={() => {
              if (option.kind === "exec" || option.kind === "network") setReview({ request, index })
              else submit({ action: "command", index })
            }}>{label(option)}{option.kind === "cancel" && workerLabel && " · " + workerLabel}</button>)}
        </div>
      </>}
  </>
}
