// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { Permissions, Settings, type Section } from "../../src/web/Settings"
import type { Workspace } from "../../src/web/workspace"
import type { Pending } from "../../src/shared/events"

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const pending = (id: string): Pending => ({ generation: "g", projectId: "p", threadId: id,
  requestId: id, token: crypto.randomUUID(), turnId: "t", kind: "file", scope: { itemId: id, startedAtMs: 1 },
  decisions: ["accept"], text: "private" })
const review = vi.fn()
function settings(section: Section, requests: Pending[] = []) {
  const workspace = { connection: "connected", snapshot: { runtime: { generation: "g" },
    summaries: requests.map(p => ({ ...p, title: "Conversation " + p.threadId })), projects: [{ id: "p", available: true }],
    pending: requests, notices: [] } } as unknown as Workspace
  return <Settings section={section} select={vi.fn()} back={vi.fn()} close={vi.fn()} mobile={false}
    workspace={workspace} usage={{ view: { epoch: 1, sequence: 1, usage: null, status: "loading",
      serverTime: 0, retryAt: null }, now: 0, online: true, refreshing: false, refresh: vi.fn() }}
    review={review} theme="system" appearance={vi.fn()} />
}
it.each([
  ["complete", "No installed plugins"], ["incomplete", "Incomplete plugin inventory"],
  ["unavailable", "Installed plugins unavailable"], ["failed", "Couldn’t load installed plugins"],
])("distinguishes %s inventory", async (status, label) => {
  vi.stubGlobal("fetch", async () => Response.json({ status, rows: [] }))
  render(settings("plugins"))
  expect(await screen.findByText(label)).toBeVisible()
})
it("shows only installed metadata and separate version and connection details", async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(url === "/api/about" ?
    { webVersion: "0.5.0", cliVersion: null } : { status: "complete", rows: [{ name: "Tool", localVersion: null, enabled: false }] }))
  const view = render(settings("plugins"))
  expect(await screen.findByText("Tool")).toBeVisible()
  expect(screen.getByText(/Version unknown/)).toBeVisible()
  view.rerender(settings("about"))
  expect(await screen.findByText("0.5.0")).toBeVisible()
  expect(screen.getByText("Web UI server")).toBeVisible()
  expect(screen.getByText("Codex connection")).toBeVisible()
})
it("keeps the chooser live and never answers from Settings", () => {
  const a = pending("A"), b = pending("B")
  const view = render(settings("appearance", [a, b]))
  fireEvent.click(screen.getByRole("button", { name: "Review" }))
  expect(screen.getByText(/Conversation A/)).toBeVisible()
  view.rerender(settings("appearance", [b]))
  expect(screen.queryByText(/Conversation A/)).toBeNull()
  expect(screen.queryByText("Allow once")).toBeNull()
  fireEvent.click(screen.getByText(/Conversation B/))
  expect(review).toHaveBeenCalledWith({ projectId: "p", threadId: "B" }, b.token)
})

it("distinguishes browser disconnection from a connected server without Codex", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ webVersion: "0.5.0", cliVersion: null }))
  const about = settings("about")
  const workspace = about.props.workspace as Workspace
  const view = render(<Settings {...about.props} workspace={{ ...workspace, connection: "offline" }} />)
  expect(screen.getByText("Disconnected")).toBeVisible()
  expect(screen.getByText("Last known · Connected")).toBeVisible()
  view.rerender(<Settings {...about.props} workspace={{ ...workspace, snapshot: { ...workspace.snapshot!, runtime: { generation: null, message: "Offline" } } }} />)
  expect(await screen.findByText("0.5.0")).toBeVisible()
  expect(screen.getByText("Connected")).toBeVisible()
  expect(screen.getByText("Offline")).toBeVisible()
  expect(screen.getByText("Unavailable")).toBeVisible()
})

it("confirms only entering automatic review and preserves the revision on cancellation", async () => {
  const confirm = vi.fn(() => false)
  vi.stubGlobal("confirm", confirm)
  const save = vi.fn(async () => {})
  const settings = { reviewer: { choice: null, revision: 7 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 2 } }
  const view = render(<Permissions settings={settings} save={save} />)
  const [native, manual, automatic] = screen.getAllByRole("radio")
  expect(native).toBeChecked()
  fireEvent.click(automatic)
  expect(save).not.toHaveBeenCalled()
  expect(native).toBeChecked()
  confirm.mockReturnValue(true)
  fireEvent.click(automatic)
  expect(save).toHaveBeenCalledWith({ key: "reviewer", revision: 7, choice: "auto_review" })
  view.rerender(<Permissions settings={{ ...settings, reviewer: { choice: "auto_review", revision: 8 } }} save={save} />)
  await screen.findByRole("radio", { checked: true, name: "Approve for me" })
  await vi.waitFor(() => expect(manual).toBeEnabled())
  fireEvent.click(automatic)
  fireEvent.click(manual)
  expect(save).toHaveBeenLastCalledWith({ key: "reviewer", revision: 8, choice: "user" })
  await vi.waitFor(() => expect(native).toBeEnabled())
  fireEvent.click(native)
  expect(save).toHaveBeenLastCalledWith({ key: "reviewer", revision: 8, choice: null })
  expect(confirm).toHaveBeenCalledTimes(2)
  await vi.waitFor(() => expect(native).toBeEnabled())
})

it("places Permissions after Appearance and disables offline edits", () => {
  const page = settings("permissions")
  const workspace = page.props.workspace as Workspace
  workspace.connection = "offline"
  workspace.snapshot!.preferences = { reviewer: { choice: "user", revision: 2 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } }
  render(page)
  expect(screen.getByText("Appearance").closest("button")?.nextElementSibling).toHaveTextContent("Permissions")
  expect(screen.getByRole("radio", { checked: true })).toBeDisabled()
  expect(screen.getByText(/offline/i)).toBeVisible()
})

it("validates device sounds and stays usable when local storage is blocked", async () => {
  const { readSounds, saveSounds, closeSounds } = await import("../../src/web/sounds")
  const silent = { sound: "none", volume: 40, done: true, attention: true, worker: false, awayOnly: false } as const
  expect(readSounds()).toEqual(silent)
  const chosen = { ...silent, sound: "default", volume: 100 } as const
  saveSounds(chosen)
  expect(readSounds()).toEqual(chosen)
  const key = localStorage.key(0)!
  for (const raw of ["{", JSON.stringify({ ...chosen, volume: -1 }), JSON.stringify({ ...chosen, done: "yes" }),
    JSON.stringify({ ...chosen, volume: 101 }), JSON.stringify({ ...silent, sound: "invalid" })]) {
    localStorage.setItem(key, raw)
    expect(readSounds()).toEqual(silent)
  }
  localStorage.clear()
  vi.stubGlobal("localStorage", undefined)
  saveSounds(chosen)
  expect(readSounds()).toEqual(chosen)
  closeSounds()
})

it("keeps muted controls, Boop selection and tab sync silent until explicit Preview", async () => {
  const { closeSounds } = await import("../../src/web/sounds")
  const attempt = vi.fn()
  vi.stubGlobal("AudioContext", class { constructor() { attempt(); throw new Error() } })
  render(settings("notifications"))
  const sound = screen.getByRole("combobox", { name: "Sound" })
  expect(screen.getByRole("option", { name: "Boop" })).toBeEnabled()
  const volume = screen.getByRole("slider", { name: "Volume" })
  const preview = screen.getByRole("button", { name: "Preview" })
  const worker = screen.getByLabelText("A delegated agent finishes")
  const away = screen.getByLabelText("Only when I’m away from the chat")
  for (const control of [volume, preview, worker, away]) expect(control).toBeDisabled()
  fireEvent.change(sound, { target: { value: "boop" } })
  expect(sound).toHaveValue("boop")
  expect(preview).toBeEnabled()
  fireEvent.click(worker)
  fireEvent.click(away)
  fireEvent.change(volume, { target: { value: "75" } })
  fireEvent.change(sound, { target: { value: "none" } })
  expect(worker).toBeChecked()
  expect(away).toBeChecked()
  expect(volume).toHaveValue("75")
  const key = localStorage.key(0)!
  localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), sound: "default", volume: 90 }))
  fireEvent(window, new StorageEvent("storage", { key }))
  expect(volume).toHaveValue("90")
  expect(attempt).not.toHaveBeenCalled()
  fireEvent.click(preview)
  expect(await screen.findByText(/couldn’t play.*Preview/)).toBeVisible()
  localStorage.clear()
  cleanup()
  closeSounds()
})

it("keeps predictions off and allows withdrawing unavailable naming across devices", async () => {
  const page = settings("conversations")
  const workspace = page.props.workspace as Workspace
  const snapshot = workspace.snapshot!
  snapshot.preferences = { reviewer: { choice: null, revision: 1 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 3 } }
  const edits: unknown[] = []
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/assistance/models") return Response.json({
      models: [{ model: "luna", name: "Luna", efforts: ["low"], defaultEffort: "low" }],
      effective: { model: "luna", effort: "low" }, fallback: false,
    })
    edits.push([path, JSON.parse(String(init.body))])
    return Response.json(snapshot.preferences)
  })
  const view = render(page)
  expect(Array.from(screen.getByRole("navigation").children, el => el.textContent)).toEqual([
    "Appearance", "Permissions", "Conversations", "Notifications", "Subscription", "Installed plugins", "About",
  ])
  const automatic = screen.getByLabelText("Automatically name new conversations")
  const predictions = screen.getByLabelText("Prompt predictions")
  expect(predictions).not.toBeChecked()
  expect(predictions).toBeDisabled()
  expect(automatic).toBeDisabled()
  expect(screen.getByText(/first three successful exchanges/)).toBeVisible()
  expect(screen.getByText(/additional subscription usage/)).toBeVisible()
  snapshot.titlesAvailable = true
  view.rerender(<Settings {...page.props} />)
  expect(screen.getByText(/experimental features/i)).toBeVisible()
  expect(screen.getByText(/tools.*hooks/i)).toBeVisible()
  expect(predictions).toBeEnabled()
  await screen.findAllByRole("option", { name: "Luna" })
  expect(screen.getByLabelText("Prediction model")).toHaveValue("")
  fireEvent.click(automatic)
  await vi.waitFor(() => expect(automatic).toBeEnabled())
  expect(edits).toEqual([["/api/preferences", { key: "naming", revision: 3, enabled: true }]])
  snapshot.titlesAvailable = false
  snapshot.preferences.naming = { enabled: true, revision: 4 }
  view.rerender(<Settings {...page.props} />)
  expect(automatic).toBeChecked()
  fireEvent.click(automatic)
  await vi.waitFor(() => expect(automatic).toBeEnabled())
  expect(edits[1]).toEqual(["/api/preferences", { key: "naming", revision: 4, enabled: false }])
})

it("distinguishes loading, failed model discovery and a missing override on retry", async () => {
  const page = settings("conversations")
  const snapshot = (page.props.workspace as Workspace).snapshot!
  snapshot.titlesAvailable = true
  snapshot.preferences = { reviewer: { choice: null, revision: 0 }, naming: { enabled: false, revision: 0 },
    predictions: { enabled: false, revision: 2, model: "terra" } }
  const loading = Promise.withResolvers<Response>()
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(loading.promise).mockResolvedValue(Response.json({
    models: [{ model: "luna", name: "Luna", efforts: ["low"], defaultEffort: "low" }],
    effective: { model: "luna", effort: "low" }, fallback: false,
  })))
  render(page)
  expect(screen.queryByText("terra (unavailable)")).toBeNull()
  loading.reject(new Error("lost"))
  const retry = await screen.findByRole("button", { name: "Retry models" })
  expect(screen.queryByText("terra (unavailable)")).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByText("terra (unavailable)")).toBeInTheDocument()
  expect(screen.getByLabelText("Prompt predictions")).toBeDisabled()
})
