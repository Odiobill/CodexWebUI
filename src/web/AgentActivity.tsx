import { useState } from "react"
import { ChevronDown, ChevronUp, Network } from "lucide-react"
import type { Activity, AgentStop, AgentView } from "../shared/agents"
import { Modal } from "./ProjectDialog"
import type { Pending } from "../shared/events"

type Props = {
  activity: Activity
  pending: Pending[]
  generation: string
  enabled?: boolean
  stop(input: AgentStop): Promise<void>
  review(token: string): void
}

const parent = { working: "working", completed: "completed", interrupted: "stopped", failed: "failed", unknown: "status unknown" }
const status = { working: "Working", waiting: "Waiting", stopping: "Stopping…", unknown: "Stop uncertain" }

type StopProps = Pick<Props, "activity" | "generation" | "stop" | "enabled"> & { agent: AgentView }

function WorkerStop({ agent, activity, generation, enabled, stop }: StopProps) {
  const [confirming, confirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [uncertain, setUncertain] = useState<AgentView>()
  const disabled = !enabled || !generation || sending || uncertain === agent ||
    agent.state === "stopping" || agent.state === "unknown"
  if (disabled && confirming) confirm(false)
  async function interrupt() {
    confirm(false)
    setSending(true)
    setUncertain(undefined)
    try {
      await stop({ ...activity.target, generation, agentToken: agent.agentToken, turnToken: agent.turnToken })
    } catch {
      setUncertain(agent)
      setSending(false)
    }
  }
  return <>
    <button aria-label={"Stop " + agent.label} disabled={disabled} onClick={() => confirm(true)}>Stop</button>
    {uncertain && <span role="alert">Stop delivery uncertain. Check activity.</span>}
    {confirming && !disabled && <Modal title={"Stop " + agent.label + "?"} close={() => confirm(false)}>
      <p>This interrupts the agent’s current task. Changes already made remain. Other agents may continue.</p>
      <div className="row" onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); confirm(false) }
      }}>
        <button onClick={() => confirm(false)}>Cancel</button>
        <button className="primary" onClick={() => void interrupt()}>Stop agent</button>
      </div>
    </Modal>}
  </>
}

export function AgentActivity({ activity, pending, generation, review, stop, enabled = true }: Props) {
  const [expanded, expand] = useState(false)
  const count = activity.agents.length
  if (!count) return null
  return <div className="wrap agent-activity">
    <button className="agent-summary" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      <Network size={17} /><span className="fill"><strong>Main task {parent[activity.parent]}</strong>
        <span>{count} agent{count === 1 ? "" : "s"} still active</span>
        {!!pending.length && <span className="waiting"> · {pending.length} request{pending.length === 1 ? "" : "s"} awaiting input</span>}
      </span>{expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
    </button>
    <div hidden={!expanded} className="agent-list">
      <small>Wait for agents to finish before continuing in the CLI.</small>
      {activity.agents.map(agent => {
        const request = pending.find(p => p.source?.agentToken === agent.agentToken)
        return <div className="row" key={agent.turnToken}>
          <span className="fill"><strong>{agent.label}</strong>{agent.via && " via " + agent.via}
            {agent.role && " · " + agent.role}{agent.task && <small>{agent.task}</small>}
            <small>{status[agent.state]}</small></span>
          {request && <button aria-label={"Review " + agent.label} disabled={!generation || !enabled}
            onClick={() => { expand(false); review(request.token) }}>Review</button>}
          <WorkerStop key={JSON.stringify([generation, agent.agentToken, agent.turnToken, agent.label])}
            agent={agent} enabled={enabled} activity={activity} generation={generation} stop={stop} />
        </div>
      })}
    </div>
  </div>
}
