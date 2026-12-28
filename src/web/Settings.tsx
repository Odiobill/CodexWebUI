import { NotificationSettings } from "./NotificationSettings"
import { ownerSettingsSchema, type OwnerSettings, type PreferenceEdit } from "../shared/preferences"
import { resolveReviewer, type Reviewer, type ReviewerState } from "../shared/reviewer"
import { reviewerLabel } from "./ReviewerControl"
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowLeft, Bell, MessagesSquare, ShieldCheck, ChevronRight, CircleHelp, Info, Package, Palette, RefreshCw, ChartNoAxesColumn } from "lucide-react"
import type { Target } from "../shared/api"
import { sameTarget } from "../shared/events"
import { inventorySchema, aboutSchema, type Inventory, type About } from "../shared/installation"
import type { Workspace } from "./workspace"
import { request } from "./client"
import { UsageDetails } from "./Usage"
import type { UsageController } from "./useUsage"

const sections = {
  appearance: ["Appearance", Palette], permissions: ["Permissions", ShieldCheck],
  conversations: ["Conversations", MessagesSquare],
  notifications: ["Notifications", Bell],
  subscription: ["Subscription", ChartNoAxesColumn],
  plugins: ["Installed plugins", Package], about: ["About", Info],
} as const
export type Section = keyof typeof sections
type Props = {
  current?: ReviewerState
  workspace: Workspace
  usage: UsageController
  section: Section | null
  mobile: boolean
  theme: string
  appearance(value: string): void
  select(section: Section): void
  close(): void
  back(): void
  review(target: Target | null, token: string): void
}

function Attention({ workspace: { snapshot, connection }, review }: Pick<Props, "workspace" | "review">) {
  const [choosing, setChoosing] = useState(false)
  const pending = snapshot?.pending.filter(p => p.generation === snapshot.runtime.generation) ?? []
  const active = snapshot?.notices.filter(n => !n.dismissed) ?? []
  // The workspace groups unassigned warnings behind the first active detail.
  const global = active.filter(n => !n.target)
  const warnings = active.filter(n => n.target || n === global[0])
  const ready = connection === "connected" && !!snapshot?.runtime.generation
  const allowed = (target: Target) => ready && snapshot?.projects.some(p => p.id === target.projectId && p.available)
  function reveal({ projectId, threadId, token }: typeof pending[number]) {
    review({ projectId, threadId }, token)
  }
  useEffect(() => { if (!pending.length) setChoosing(false) }, [pending.length])
  return <>
    {!!pending.length && <div className="warning">
      <div className="row"><CircleHelp size={17} />
        <strong className="fill" role="status">Codex needs input{pending.length > 1 && " (" + pending.length + ")"}</strong>
        <button disabled={!ready || (pending.length === 1 && !allowed(pending[0]))}
          onClick={() => pending.length === 1 ? reveal(pending[0]) : setChoosing(!choosing)}>Review</button>
      </div>
      {choosing && pending.map((p, index) => <button className="attention-row" key={p.token}
        disabled={!allowed(p)} onClick={() => reveal(p)}>
        {index + 1}. {snapshot?.summaries.find(s => sameTarget(p, s))?.title ||
          snapshot?.projects.find(project => project.id === p.projectId)?.name || "Conversation"} · {p.kind}
      </button>)}
    </div>}
    {warnings.map(n => <div key={n.id} className="row warning">
      <strong className="fill">Approval unavailable{!n.target && global.length > 1 && " (" + global.length + ")"}</strong>
      <button disabled={connection !== "connected" || !!n.target && !allowed(n.target)}
        onClick={() => review(n.target, n.id)}>See details</button>
    </div>)}
  </>
}

function Plugins({ online }: { online: boolean }) {
  const [value, setValue] = useState<Inventory>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!online) return
    const handle = new AbortController()
    setValue(undefined)
    void request("/api/plugins/installed", { method: "POST", body: "{}", signal: handle.signal }).then(raw => {
      if (!handle.signal.aborted) setValue(inventorySchema.parse(raw))
    }).catch(() => { if (!handle.signal.aborted) setValue({ status: "failed", rows: [] }) })
    return () => handle.abort()
  }, [online, attempt])
  return <>
    <p>Installed for the service profile. Project marketplaces may differ. Manage plugins in the CLI.</p>
    {!online || value?.status === "unavailable" ? <p>Installed plugins unavailable</p>
      : !value ? <p>Loading installed plugins…</p>
      : value.status === "failed" ? <><p>Couldn’t load installed plugins</p><button onClick={() => retry(n => n + 1)}>Retry</button></>
      : <>
        {value.status === "incomplete" ? <p>Incomplete plugin inventory</p> : !value.rows.length && <p>No installed plugins</p>}
        {value.rows.map((row, i) => <div key={i} className="plugin-row">
          <b>{row.name}</b> {value.rows.some((r, j) => i !== j && r.name === row.name) && <small>#{i + 1}</small>}
          <div>{row.localVersion ? "Version " + row.localVersion : "Version unknown"} · {row.enabled == null
            ? "State unknown" : row.enabled ? "Enabled" : "Disabled"}</div>
        </div>)}
      </>}
  </>
}

function AboutSection({ workspace }: Pick<Props, "workspace">) {
  const [value, setValue] = useState<About>()
  const server = workspace.connection === "connected"
  const codex = !!workspace.snapshot?.runtime.generation
  useEffect(() => {
    if (!server) return
    const handle = new AbortController()
    void request("/api/about", { signal: handle.signal }).then(raw => {
      if (!handle.signal.aborted) setValue(aboutSchema.parse(raw))
    }).catch(() => { if (!handle.signal.aborted) setValue(undefined) })
    return () => handle.abort()
  }, [server, codex])
  return <dl>
    <dt>Web UI version</dt><dd>{value?.webVersion ?? "Unavailable"}</dd>
    <dt>Codex CLI</dt><dd>{codex && value?.cliVersion || "Unavailable"}</dd>
    <dt>Web UI server</dt><dd>{server ? "Connected" : workspace.connection === "offline" ? "Disconnected" : "Connecting"}</dd>
    <dt>Codex connection</dt><dd>{!server && "Last known · "}{codex ? "Connected" : "Offline"}</dd>
  </dl>
}

type PermissionProps = {
  settings: OwnerSettings
  current?: ReviewerState
  save(edit: PreferenceEdit): Promise<void>
  offline?: boolean
}

export function Permissions({ settings, current, save, offline }: PermissionProps) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const global = settings.reviewer
  async function change(choice: Reviewer | null) {
    if (offline || saving || choice === global.choice) return
    if (choice === "auto_review" && !window.confirm(
      "Enable automatic review for new and existing conversations using the Settings default across all projects and devices? Explicit choices and active work stay unchanged. Codex may still ask you."
    )) return
    setSaving(true)
    setFailed(false)
    try { await save({ key: "reviewer", revision: global.revision, choice }) }
    catch { setFailed(true) }
    finally { setSaving(false) }
  }
  return <>
    <fieldset className="permissions" disabled={offline || saving}>
      <legend>Default approval behavior</legend>
      {([null, "user", "auto_review"] as const).map(choice =>
        <label key={choice ?? "native"}>
          <input type="radio" name="reviewer" checked={global.choice === choice} aria-label={reviewerLabel(choice)}
            aria-describedby={"description-" + choice} onChange={() => void change(choice)} />
          <span>{reviewerLabel(choice)}
            <small id={"description-" + choice}>{choice === null
              ? "Follow Codex, which may use automatic review or retain a previous override in this session."
              : choice === "user" ? "Ask you when an action needs approval."
              : "Let Codex review eligible actions automatically. It may still ask you."}</small>
          </span>
        </label>)}
    </fieldset>
    {offline && <p role="status">Offline. Reconnect to change the default.</p>}
    {saving && <p role="status">Saving…</p>}
    {failed && <p role="alert">Could not confirm the change. Review the current default before trying again.</p>}
    <p>Applies to the next normal turn in new and existing conversations using the Settings default
      across all projects and devices. Explicit choices, active work and pending approvals stay unchanged.</p>
    {current && <p>Current conversation · {current.choice ? reviewerLabel(current.choice) + " (explicit)"
      : "Settings default · " + reviewerLabel(resolveReviewer(current, global))}</p>}
  </>
}

function Conversations({ naming, available, offline, save }: Pick<PermissionProps, "offline" | "save"> & {
  naming?: OwnerSettings["naming"]
  available: boolean
}) {
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  async function toggle() {
    if (!naming || saving || offline || (!available && !naming.enabled)) return
    setSaving(true)
    setFailed(false)
    try { await save({ key: "naming", revision: naming.revision, enabled: !naming.enabled }) }
    catch { setFailed(true) }
    finally { setSaving(false) }
  }
  return <>
    <label className="row"><strong className="fill">Automatically name new conversations</strong>
      <input type="checkbox" checked={!!naming?.enabled} aria-describedby="naming-info"
        disabled={offline || saving || !naming || (!available && !naming.enabled)} onChange={() => void toggle()} />
    </label>
    <div id="naming-info">
      <p>When you turn this on, Codex can name a new Web UI conversation once during its first three successful exchanges.
        This applies across devices. Existing conversations and names you choose stay unchanged.</p>
      <p>Using conversation context to generate titles may incur additional subscription usage.</p>
      {offline || !naming ? <p>Reconnect to change this setting.</p>
        : !available && <p>Title generation is unavailable because this Codex connection hasn’t been verified for it.</p>}
    </div>
    {saving && <p role="status">Saving…</p>}
    {failed && <p role="alert">Could not confirm the change. Review the current setting before trying again.</p>}
    <label className="row"><strong className="fill">Prompt predictions</strong>
      <input type="checkbox" disabled checked={false} aria-describedby="prediction-info" />
    </label>
    <p id="prediction-info">Off. The connected Codex version doesn’t support prompt predictions.</p>
  </>
}

export function Settings(props: Props) {
  const { section, mobile, workspace, usage, select, back, close, theme, appearance } = props
  async function savePreference(edit: PreferenceEdit) {
    try {
      ownerSettingsSchema.parse(await request("/api/preferences", {
        method: "POST", body: JSON.stringify(edit), signal: AbortSignal.timeout(15000),
      }))
    } catch (error) {
      workspace.refresh()
      throw error
    }
  }
  const heading = useRef<HTMLHeadingElement>(null)
  const detail = section ?? (mobile ? null : "appearance")
  useLayoutEffect(() => { heading.current?.focus() }, [detail, mobile])
  useEffect(() => {
    if (detail === "subscription") void usage.refresh("settings")
  }, [detail, usage.refresh])
  return <div className="settings" role="region" aria-label="Settings"
    onKeyDown={e => { if (e.key === "Escape" && !e.repeat) { e.preventDefault(); back() } }}>
    <div className="settings-inner">
      <div className="settings-rail">
        <button onClick={mobile && detail ? back : close}>
          <ArrowLeft size={17} />{mobile && detail ? "Back to Settings" : "Back to chat"}</button>
        {!mobile && <Menu section={detail} select={select} />}
      </div>
      <div className="settings-content">
        <h1 tabIndex={-1} ref={heading}>{mobile && detail ? sections[detail][0] : "Settings"}</h1>
        <Attention {...props} />
        {!detail && <Menu section={detail} select={select} />}
        {detail && !mobile && <h2>{sections[detail][0]}</h2>}
        {detail === "appearance" && <>
          <label className="row"><span className="fill">Theme</span>
            <select aria-label="Appearance" value={theme} onChange={event => appearance(event.target.value)}>
              <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </label>
          <p>Applies to this device.</p>
        </>}
        {detail === "permissions" && (workspace.snapshot?.preferences
          ? <Permissions settings={workspace.snapshot.preferences} current={props.current}
              offline={workspace.connection !== "connected"} save={savePreference} />
          : <p role="status">Approval preferences unavailable. Reconnect to refresh.</p>)}
        {detail === "conversations" && <Conversations naming={workspace.snapshot?.preferences?.naming}
          available={!!workspace.snapshot?.titlesAvailable && !!workspace.snapshot.runtime.generation}
          offline={workspace.connection !== "connected"} save={savePreference} />}
        {detail === "notifications" && <NotificationSettings />}
        {detail === "subscription" && <>
          <UsageDetails controller={usage} />
          {usage.view.usage?.readAt != null && <p>Last updated {new Date(usage.view.usage.readAt).toLocaleString()}</p>}
          <button disabled={!usage.online || usage.refreshing || (usage.view.retryAt ?? 0) > usage.now}
            onClick={() => void usage.refresh("manual")}><RefreshCw size={15} /> Refresh</button>
        </>}
        {detail === "plugins" && <Plugins key={JSON.stringify([workspace.snapshot?.runtime.generation, usage.view.epoch])} online={usage.online} />}
        {detail === "about" && <AboutSection key={workspace.snapshot?.runtime.generation} workspace={workspace} />}
      </div>
    </div>
  </div>
}

function Menu({ section, select }: Pick<Props, "section" | "select">) {
  return <nav aria-label="Settings sections">{(Object.keys(sections) as Section[]).map(key => {
    const [label, Icon] = sections[key]
    return <button key={key} aria-current={section === key ? "page" : undefined} onClick={() => select(key)}>
      <Icon size={17} /><span className="fill">{label}</span><ChevronRight size={15} />
    </button>
  })}</nav>
}
