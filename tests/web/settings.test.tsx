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
    { webVersion: "0.2.0", cliVersion: null } : { status: "complete", rows: [{ name: "Tool", localVersion: null, enabled: false }] }))
  const view = render(settings("plugins"))
  expect(await screen.findByText("Tool")).toBeVisible()
  expect(screen.getByText(/Version unknown/)).toBeVisible()
  view.rerender(settings("about"))
  expect(await screen.findByText("0.2.0")).toBeVisible()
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
  vi.stubGlobal("fetch", async () => Response.json({ webVersion: "0.2.0", cliVersion: null }))
  const about = settings("about")
  const workspace = about.props.workspace as Workspace
  const view = render(<Settings {...about.props} workspace={{ ...workspace, connection: "offline" }} />)
  expect(screen.getByText("Disconnected")).toBeVisible()
  expect(screen.getByText("Last known · Connected")).toBeVisible()
  view.rerender(<Settings {...about.props} workspace={{ ...workspace, snapshot: { ...workspace.snapshot!, runtime: { generation: null, message: "Offline" } } }} />)
  expect(await screen.findByText("0.2.0")).toBeVisible()
  expect(screen.getByText("Connected")).toBeVisible()
  expect(screen.getByText("Offline")).toBeVisible()
  expect(screen.getByText("Unavailable")).toBeVisible()
})

it("confirms only entering automatic review and preserves the revision on cancellation", async () => {
  const confirm = vi.fn(() => false)
  vi.stubGlobal("confirm", confirm)
  const save = vi.fn(async () => {})
  const settings = { reviewer: { choice: null, revision: 7 }, naming: { enabled: false, revision: 2 } }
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
  workspace.snapshot!.preferences = { reviewer: { choice: "user", revision: 2 }, naming: { enabled: false, revision: 0 } }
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
    JSON.stringify({ ...chosen, volume: 101 }), JSON.stringify({ ...silent, sound: "boop" })]) {
    localStorage.setItem(key, raw)
    expect(readSounds()).toEqual(silent)
  }
  localStorage.clear()
  vi.stubGlobal("localStorage", undefined)
  saveSounds(chosen)
  expect(readSounds()).toEqual(chosen)
  closeSounds()
})

it("keeps muted controls, unavailable Boop and tab sync silent until explicit Preview", async () => {
  const { closeSounds } = await import("../../src/web/sounds")
  const attempt = vi.fn()
  vi.stubGlobal("AudioContext", class { constructor() { attempt(); throw new Error() } })
  render(settings("notifications"))
  const sound = screen.getByRole("combobox", { name: "Sound" })
  expect(screen.getByRole("option", { name: "Boop" })).toBeDisabled()
  expect(screen.getByText(/Boop.*unavailable/i)).toBeVisible()
  const volume = screen.getByRole("slider", { name: "Volume" })
  const preview = screen.getByRole("button", { name: "Preview" })
  const worker = screen.getByLabelText("A delegated agent finishes")
  const away = screen.getByLabelText("Only when I’m away from the chat")
  for (const control of [volume, preview, worker, away]) expect(control).toBeDisabled()
  fireEvent.change(sound, { target: { value: "default" } })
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
