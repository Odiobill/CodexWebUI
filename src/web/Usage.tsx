import { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import { severity, type Meter, type UsageWindow } from "../shared/usage"
import type { UsageController } from "./useUsage"
import { storage } from "./session"

function duration(minutes: number | null, fallback: string, short = false) {
  if (!minutes) return fallback
  const [size, unit] = minutes % 1440 === 0 ? [1440, "day"] : minutes % 60 === 0 ? [60, "hour"] : [1, "minute"]
  const count = minutes / size
  return short ? count + unit[0] : count + " " + unit + (count === 1 ? "" : "s")
}
function percent(left: number | null) {
  if (left === null) return "Unknown"
  const rounded = Math.round(left * 10) / 10
  if (rounded === 0 && left > 0) return "<0.1%"
  return (severity(rounded) === severity(left) ? rounded : rounded + 0.1) + "%"
}
const slots = (meter: Meter) => (["primary", "secondary"] as const).flatMap(key => {
  const value = meter[key]
  return value ? [{ value, name: key === "primary" ? "Primary" : "Secondary" }] : []
})
const warning = (left: number | null) => left == null || left > 25 ? "" : left <= 10 ? "Critical" : "Warning"

function Reset({ at, now, failed }: { at: number; now: number; failed: boolean }) {
  if (at <= now) return <small>{failed ? "Reset unconfirmed" : "Checking for reset"}</small>
  const minutes = Math.ceil((at - now) / 60000)
  const countdown = minutes >= 1440 ? Math.floor(minutes / 1440) + "d " + Math.floor(minutes % 1440 / 60) + "h"
    : minutes >= 60 ? Math.floor(minutes / 60) + "h " + minutes % 60 + "m" : minutes + "m"
  const date = new Date(at)
  const same = date.toDateString() === new Date(now).toDateString()
  const local = date.toLocaleString(undefined, { hour: "2-digit", minute: "2-digit",
    ...(!same && { month: "short", day: "numeric" }) })
  return <small>Resets <time dateTime={date.toISOString()}>{local}</time> · in {countdown}</small>
}
function WindowRow({ value, name, controller }: { value: UsageWindow; name: string; controller: UsageController }) {
  const { remaining, durationMins, resetAtMs } = value
  const label = duration(durationMins, name)
  return <div className={"quota-window " + (remaining === null ? "" : severity(remaining))}>
    <div className="row"><span className="fill">{label}</span>
      <strong>{remaining === null ? "Unknown" : percent(remaining) + " left"} {warning(remaining)}</strong></div>
    {remaining !== null && <div className="bar" role="progressbar" aria-label={label + " remaining"}
      aria-valuenow={remaining} aria-valuemin={0} aria-valuemax={100}>
      <div style={{ width: remaining + "%" }} /></div>}
    {resetAtMs === null ? <small>Reset unknown</small> :
      <Reset at={resetAtMs} now={controller.now} failed={controller.view.status === "failed" || !controller.online} />}
  </div>
}

export function UsageDetails({ controller }: { controller: UsageController }) {
  const { view: { usage, status }, now } = controller
  return <div className="quota-details">
    {status === "loading" && <span>Checking usage…</span>}
    {status === "unavailable" && <span>Usage unavailable</span>}
    {status === "failed" && <span>Usage refresh failed</span>}
    {usage?.partial && <small>Incomplete usage data</small>}
    {usage?.plan && <strong className="plan">{usage.plan.replaceAll("_", " ")}</strong>}
    {usage?.credits && <span>Credits · {usage.credits.unlimited ? "Unlimited" : usage.credits.balance ?? "Unknown"}</span>}
    {usage?.meters.map(m => {
      const stale = now - m.observedAt >= 600000
      return <section className={stale ? "quota-stale" : ""} key={m.id}>
        <b>{m.label ?? (m.id === usage.mainId ? "Subscription" : "Additional meter")}</b>
        {stale && <small> · Stale</small>}
        {!slots(m).length && <small> Windows unavailable</small>}
        {slots(m).map(slot => <WindowRow {...slot} controller={controller} key={slot.name} />)}
        {(stale || status === "failed") && <small>Last updated {new Date(m.observedAt).toLocaleString()}</small>}
      </section>
    })}
  </div>
}

type UsageWidgetProps = { controller: UsageController; mobile: boolean; openSubscription?(): void }
export function UsageWidget({ controller, mobile, openSubscription }: UsageWidgetProps) {
  const key = mobile ? "usageMobile" : "usageDesktop"
  const [expanded, setExpanded] = useState(() => ({
    usageMobile: storage("usageMobile") === "open", usageDesktop: storage("usageDesktop") !== "closed",
  }))
  const open = expanded[key]
  const { usage, status } = controller.view
  const main = usage?.meters.find(m => m.id === usage.mainId)
  const worst = warning(Math.min(100, ...usage?.meters.flatMap(m => slots(m).map(s => s.value.remaining ?? 100)) ?? []))
  const stale = usage?.meters.some(m => controller.now - m.observedAt >= 600000)
  const Icon = open ? ChevronDown : ChevronRight
  return <div className="quota">
    <button className="quota-toggle" aria-expanded={open} onClick={() => {
      storage(key, open ? "closed" : "open")
      setExpanded({ ...expanded, [key]: !open })
    }}>
      <Icon size={15} /> Usage
      {!open && <span>{main ? slots(main).map(({ value, name }) =>
        duration(value.durationMins, name, true) + " " + percent(value.remaining)).join(" · ") :
        usage ? "Multiple limits" : status === "failed" ? "Failed" : status === "unavailable" ? "Unavailable" : "Checking…"}
        {stale && " · Stale"}</span>}
      {worst && <b className={worst.toLowerCase()}>{worst}</b>}
    </button>
    {open && <div className="quota-body">
      <UsageDetails controller={controller} />
      {openSubscription && <button onClick={openSubscription}>View subscription details<ChevronRight size={14} /></button>}
    </div>}
  </div>
}
