import { useId, useState } from "react"
import { MessageCircleQuestionMark } from "lucide-react"
import type { Decision, Pending, RequestKey } from "../shared/events"
import { ApiError, message } from "./client"

export type RequestProps = {
  request: Pending
  fileSummary?: string
  onAnswer(key: RequestKey, decision: Decision): Promise<void>
}
type Field = Extract<Pending, { kind: "mcp" }>["fields"]["properties"][string]
type Question = Extract<Pending, { kind: "input" }>["fields"][number]
type Values = Extract<Decision, { action: "accept" }>["values"]
type Value = Values[string]

function defaults(request: Pending): Values {
  if (request.kind !== "mcp") return {}
  return Object.fromEntries(Object.entries(request.fields.properties).flatMap(([name, field]) =>
    field.default != null ? [[name, field.default]] : []))
}

function FormField({ name, field, value, change, required }: {
  name: string; field: Field; value?: Value; change(value?: Value): void; required: boolean
}) {
  const title = (field.title || name) + (required ? " *" : "")
  const id = useId()
  const label = <label htmlFor={id}>{title}</label>
  const description = field.description && <small>{field.description}</small>
  if (field.type === "boolean") {
    return <div><label><input type="checkbox" checked={value === true}
      onChange={event => change(event.target.checked)} /> {title}</label>{description}
      {value === undefined && <button type="button" onClick={() => change(false)}>Set to false</button>}
      {value === false && <small>False</small>}
    </div>
  }
  if (field.type === "array") {
    const choices = "enum" in field.items ? field.items.enum.map(item => ({ title: item, const: item })) : field.items.anyOf
    const selected = Array.isArray(value) ? value : []
    return <fieldset><legend>{title}</legend>{description}
      {choices.map((option, i) => <label key={i}>
        <input type="checkbox" checked={selected.includes(option.const)}
          onChange={event => change(event.target.checked ? [...selected, option.const] : selected.filter(v => v !== option.const))} />
        {" "}{option.title}
      </label>)}
      {value === undefined && <button type="button" onClick={() => change([])}>Select none</button>}
    </fieldset>
  }
  if (field.type === "string" && ("enum" in field || "oneOf" in field)) {
    const choices = "enum" in field ? field.enum.map((item, i) => ({ title: field.enumNames?.[i] ?? item, const: item })) : field.oneOf
    const selected = choices.findIndex(option => option.const === value)
    return <div>{label}{description}<select id={id} value={selected} onChange={event =>
      change(choices[Number(event.target.value)]?.const)}>
      <option value={-1}>Choose…</option>
      {choices.map((option, i) => <option key={i} value={i}>{option.title}</option>)}
    </select></div>
  }
  return <div>{label}{description}
    {field.type === "string" ? <input id={id} value={String(value ?? "")} placeholder={field.format ?? ""}
      onChange={event => change(event.target.value)} /> :
      <input id={id} type="number" step={field.type === "integer" ? 1 : "any"}
        min={field.minimum ?? undefined} max={field.maximum ?? undefined} value={String(value ?? "")}
        onChange={event => change(event.target.value || undefined)} />}
  </div>
}

function QuestionField({ question: q, change }: { question: Question; change(answer?: string): void }) {
  const name = useId()
  const [custom, setCustom] = useState(!q.options?.length)
  return <fieldset><legend>{q.header} · {q.question}</legend>
    {q.options?.map((option, i) => <label key={i}>
      <input type="radio" name={name} onChange={() => { setCustom(false); change(option.label) }} />
      {" "}{option.label} <small>{option.description}</small>
    </label>)}
    {!!q.options?.length && q.isOther && <label>
      <input type="radio" name={name} onChange={() => { setCustom(true); change() }} /> Other
    </label>}
    {custom && <input aria-label={q.question} type={q.isSecret ? "password" : "text"} autoComplete="off"
      onChange={event => change(event.target.value)} />}
  </fieldset>
}

const labels = {
  accept: "Accept", acceptForSession: "Accept for session", decline: "Decline", cancel: "Cancel",
  execpolicy: "Accept and update execution policy", turn: "Allow for this turn", session: "Allow for session", submit: "Submit",
}
const kinds = { command: "Command approval", file: "File change approval", permissions: "Permissions", input: "Question", mcp: "MCP request" }

function Scope({ request: p }: { request: Pending }) {
  if (p.kind === "mcp") return <p>Server · {p.scope.serverName} {p.scope.environmentId}</p>
  if (p.kind === "input") return <small>{p.scope.isBlocking ? "Blocking" : "Non-blocking"}
    {p.scope.autoResolutionMs != null && " · Automatic resolution after " + p.scope.autoResolutionMs + " ms"}</small>
  const scope = p.scope
  return <>
    {scope.reason && scope.reason !== p.text && <p>{scope.reason}</p>}
    {"cwd" in scope && scope.cwd && <div>Directory · {scope.cwd}</div>}
    {"environmentId" in scope && scope.environmentId && <div>Environment · {scope.environmentId}</div>}
    {p.kind === "file" && p.scope.grantRoot && <div>Grant root · {p.scope.grantRoot}</div>}
    {p.kind === "permissions" && <pre>{JSON.stringify(p.scope.permissions, null, 2)}</pre>}
    {p.kind === "command" && <>
      {p.scope.command && p.scope.command !== p.text && <pre>{p.scope.command}</pre>}
      {p.scope.networkApprovalContext && <div>Network · {p.scope.networkApprovalContext.protocol} · {p.scope.networkApprovalContext.host}</div>}
      {p.scope.proposedExecpolicyAmendment && <div>Execution policy · {JSON.stringify(p.scope.proposedExecpolicyAmendment)}</div>}
    </>}
    <details><summary>Request details</summary><pre>{JSON.stringify(scope, null, 2)}</pre></details>
  </>
}

export function RequestForm(props: RequestProps) {
  return <Prompt key={props.request.token} {...props} />
}

function Prompt({ request: p, onAnswer, fileSummary }: RequestProps) {
  const [values, setValues] = useState(() => defaults(p))
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState("")
  const [error, setError] = useState("")
  const [uncertain, setUncertain] = useState<Pending>()
  function set(name: string, value?: Value) {
    const next = { ...values }
    if (value === undefined) delete next[name]
    else next[name] = value
    setValues(next)
  }
  async function send(decision: Decision) {
    const { projectId, threadId, token, generation, requestId } = p
    setBusy(true)
    setError("")
    setUncertain(undefined)
    try {
      await onAnswer({ projectId, threadId, token, generation, requestId }, decision)
      setOutcome("Answered")
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setOutcome("Already answered")
      else if (e instanceof ApiError && e.status === 400) { setError(message(e)); setBusy(false) }
      else { setUncertain(p); setBusy(false) }
    }
  }
  function choose(action: Exclude<Decision["action"], "network">) {
    if (action === "accept" && p.kind === "mcp") {
      if (p.fields.required?.some(name => !Object.hasOwn(values, name))) return setError("Complete the required fields.")
      const typed = { ...values }
      for (const [name, field] of Object.entries(p.fields.properties)) {
        if ((field.type !== "number" && field.type !== "integer") || !Object.hasOwn(values, name)) continue
        const value = Number(values[name])
        if (!Number.isFinite(value) || ((field.type === "integer" || Number.isInteger(value)) && !Number.isSafeInteger(value))) {
          return setError("Enter a valid " + field.type + " within the safe numeric range for " + (field.title || name) + ".")
        }
        typed[name] = value
      }
      return send({ action, values: typed })
    }
    if (action === "submit" && p.kind === "input") {
      const answers: Record<string, string> = {}
      for (const q of p.fields) {
        const answer = values[q.id]
        if (typeof answer !== "string") return setError("Answer every question.")
        answers[q.id] = answer
      }
      return send({ action, values: answers })
    }
    if (action !== "submit") return send({ action })
  }
  if (outcome) return <p role="status">{outcome}</p>
  // Live deltas retain the same pending object. A fresh snapshot confirms
  // the token is still pending and unlocks the existing form for manual use.
  return <fieldset className="prompt" disabled={busy || uncertain === p}>
    <legend className="row waiting"><MessageCircleQuestionMark size={17} />{kinds[p.kind]}</legend>
    <p>{p.text}</p>
    {p.kind === "file" && <pre>{fileSummary || "File details unavailable."}</pre>}
    <Scope request={p} />
    {p.kind === "mcp" && Object.entries(p.fields.properties).map(([name, field]) =>
      <FormField key={name} field={field} name={name} value={Object.hasOwn(values, name) ? values[name] : undefined}
        required={!!p.fields.required?.includes(name)} change={value => set(name, value)} />)}
    {p.kind === "input" && p.fields.map(q => <QuestionField key={q.id} question={q} change={value => set(q.id, value)} />)}
    {error && <p role="alert">{error}</p>}
    {uncertain && <p role="status">{uncertain === p ? "Delivery uncertain. Checking the conversation."
      : "This request is still open. Review your answer and submit again."}</p>}
    <div className="row actions">
      {p.decisions.map(action => action === "network" ?
        p.kind === "command" && p.scope.proposedNetworkPolicyAmendments?.map(({ host, action }, index) =>
          <button type="button" key={index} onClick={() => void send({ action: "network", index })}>
            Update network policy to {action} {host}
          </button>) :
        <button type="button" key={action} className={action === "submit" || action === "accept" ? "primary" : ""}
          onClick={() => void choose(action)}>{labels[action]}</button>)}
    </div>
  </fieldset>
}
