// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Envelope, Snapshot } from "../../src/shared/events"
import { App } from "../../src/web/App"
import { setNonce } from "../../src/web/client"

const target = { projectId: "p", threadId: "t" }
const project = { id: "p", name: "Gateway", path: "/srv/gateway", available: true }
const row = { ...target, title: "Backups", state: "waiting" as const, updatedAt: 123, unread: false }
const session = { id: "owner", expiresAt: Date.now() + 600000, csrfToken: "secret" }
const error = (status: number, message: string) => Response.json({ code: "error", message, retryable: false }, { status })
const empty = () => new Response(null, { status: 204 })
const requests: { url: string; method: string; body: any; csrf: string | null }[] = []
const sockets: Socket[] = []
let data: Snapshot
let signedIn: boolean
let handle: (url: string, method: string, body: any) => Response | Promise<Response> | undefined
let mobile: boolean

class Socket {
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
  constructor(readonly url: string) {
    sockets.push(this)
    queueMicrotask(() => {
      if (this.readyState === 0) {
        this.readyState = 1
        this.onopen?.()
      }
    })
  }
  emit(event: Envelope) { this.onmessage?.({ data: JSON.stringify(event) }) }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
}

beforeEach(() => {
  signedIn = true
  mobile = false
  handle = () => undefined
  data = {
    generation: "g", seq: 7, target: null, projects: [project], summaries: [row],
    next: { p: null }, turns: { items: [], next: null }, partials: [], pending: [], notices: [], unread: [],
    reviewer: { choice: null, revision: 0, observed: null, availability: "unknown" },
    preferences: { reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } },
    runtime: { generation: "g", message: "Connected" }, warning: null,
  }
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubGlobal("matchMedia", () => ({ matches: mobile, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("WebSocket", Socket)
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET"
    const body = init.body && JSON.parse(String(init.body))
    const csrf = new Headers(init.headers).get("x-csrf-token")
    requests.push({ url, method, body, csrf })
    if (url === "/api/login") {
      signedIn = body.password === "owner"
      return signedIn ? Response.json(session) : error(401, "Invalid password")
    }
    if (!signedIn) return error(401, "Sign in required")
    if (url === "/api/session") return Response.json(session)
    if (method !== "GET" && csrf !== "secret") return error(403, "Missing CSRF")
    if (url === "/api/logout") { signedIn = false; return empty() }
    const custom = handle(url, method, body)
    if (custom) return custom
    if (url.startsWith("/api/snapshot")) {
      if (sockets.at(-1)?.readyState !== 1) return error(503, "Socket not open")
      const params = new URL(url, location.href).searchParams
      if (params.size && (params.get("threadId") !== "t" || params.get("projectId") !== "p")) return error(404, "Unknown thread")
      return Response.json({ ...data, target: params.size ? target : null })
    }
    return error(400, "Unexpected route")
  })
})

afterEach(() => {
  cleanup()
  setNonce()
  vi.unstubAllGlobals()
  requests.length = sockets.length = 0
  localStorage.clear()
  history.replaceState(null, "", "/")
})

const button = (name: string | RegExp) => screen.findByRole("button", { name })
const click = async (name: string | RegExp) => fireEvent.click(await button(name))
const snapshots = () => requests.filter(r => r.url.startsWith("/api/snapshot"))
const main = () => within(screen.getByRole("main"))
const link = "/#/p/p/t/t"

it("authenticates a deep link before displaying it, applies appearance locally and clears private state on logout", async () => {
  signedIn = false
  history.replaceState(null, "", link)
  render(<App />)
  const input = await screen.findByLabelText("Owner password")
  fireEvent.change(input, { target: { value: "bad" } })
  await click("Sign in")
  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid password")
  fireEvent.change(input, { target: { value: "owner" } })
  await click("Sign in")
  expect(await screen.findByRole("heading", { name: "Backups" })).toBeVisible()
  expect(snapshots()[0].url).toBe("/api/snapshot?projectId=p&threadId=t")
  await click("Settings")
  fireEvent.change(screen.getByLabelText("Appearance"), { target: { value: "dark" } })
  expect(document.documentElement.dataset.theme).toBe("dark")
  await click("Back to chat")
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Settings" })).toBeNull())
  expect(JSON.stringify(localStorage)).not.toMatch(/Gateway|Backups|secret|owner|srv/)
  await click("Sign out")
  expect(await screen.findByLabelText("Owner password")).toBeVisible()
  expect(screen.queryByText("Backups")).toBeNull()
  await waitFor(() => expect(sockets[0].readyState).toBe(3))
  expect(location.hash).toBe("")
  expect(localStorage.length).toBe(1)
})

it("validates the last selection after a stale link and falls back to the chooser when both fail", async () => {
  localStorage.setItem("selection", JSON.stringify(target))
  history.replaceState(null, "", "/#/p/x/t/gone")
  const view = render(<App />)
  await screen.findByRole("heading", { name: "Backups" })
  expect(location.hash).toBe("#/p/p/t/t")
  view.unmount()
  handle = url => url.startsWith("/api/snapshot?") ? error(404, "Gone") : undefined
  render(<App />)
  expect(await screen.findByRole("heading", { name: "Choose a project" })).toBeVisible()
  expect(localStorage.getItem("selection")).toBeNull()
  await waitFor(() => expect(main().getByRole("button", { name: "Gateway" })).toBeEnabled())
  fireEvent.click(main().getByRole("button", { name: "Gateway" }))
  expect(await screen.findByRole("heading", { name: "New chat" })).toBeVisible()
  expect(localStorage.getItem("selection")).toBeNull()
})

it("previews the canonical alias and requires explicit confirmation before creating or registering", async () => {
  data.projects = []
  const preview = { path: "/srv/gateway", handle: "opaque", create: true }
  handle = url => {
    if (url === "/api/projects/preview") return Response.json(preview)
    if (url === "/api/projects") { data.projects = [project]; return Response.json(project) }
  }
  render(<App />)
  await screen.findByRole("heading", { name: "Add project" })
  fireEvent.click(main().getByRole("button", { name: "Add project" }))
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Gateway" } })
  fireEvent.change(screen.getByLabelText("Project directory"), { target: { value: "~/alias/gateway" } })
  fireEvent.click(screen.getByLabelText("Create directory"))
  await click("Preview directory")
  expect(await screen.findByText("/srv/gateway")).toBeVisible()
  expect(requests.at(-1)).toMatchObject({ url: "/api/projects/preview", body: { path: "~/alias/gateway", create: true } })
  await click("Create and add project")
  await screen.findByRole("heading", { name: "New chat" })
  expect(requests.find(r => r.url === "/api/projects")?.body).toEqual({ name: "Gateway", preview })
  expect(location.href).not.toContain("gateway")
})

it("reconnects an unavailable directory only after a new preview and confirmation", async () => {
  data.projects = [{ ...project, available: false }]
  const preview = { path: project.path, handle: "again", create: false }
  handle = url => {
    if (url.endsWith("/preview")) return Response.json(preview)
    if (url.endsWith("/reconnect")) { data.projects = [project]; return Response.json(project) }
  }
  render(<App />)
  await click("Project options for Gateway")
  await click("Reconnect directory")
  await click("Preview directory")
  await screen.findByText(project.path)
  expect(requests.find(r => r.url.endsWith("/reconnect"))).toBeUndefined()
  await click("Confirm reconnection")
  expect(await button("New chat in Gateway")).toBeEnabled()
  expect(requests.find(r => r.url.endsWith("/reconnect"))?.body).toEqual({ preview })
})

it("renames a project, explains removal and keeps the project when the server reports active work", async () => {
  handle = (url, method, body) => {
    if (url === "/api/projects/p" && method === "PATCH") {
      data.projects = [{ ...project, name: body.name }]
      return Response.json(data.projects[0])
    }
    if (url === "/api/projects/p" && method === "DELETE") return error(409, "Project has active work")
  }
  render(<App />)
  await click("Project options for Gateway")
  await click("Rename project")
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Kit" } })
  await click("Save name")
  await click("Project options for Kit")
  await click("Remove project")
  expect(screen.getByText(/history.*intact/i)).toBeVisible()
  await click("Confirm removal")
  expect(await screen.findByRole("alert")).toHaveTextContent("Project has active work")
  await click("Cancel")
  expect(await button("New chat in Kit")).toBeVisible()
})

it("keeps attention visible on the closed phone drawer and collapsed folders and returns focus on Escape", async () => {
  mobile = true
  const user = userEvent.setup()
  render(<App />)
  const toggle = await button("Projects and chats")
  await within(toggle).findByLabelText("Waiting for input")
  expect(toggle).toHaveAccessibleDescription("Waiting for input")
  await user.click(toggle)
  expect(screen.getByRole("button", { name: "Close sidebar" })).toHaveFocus()
  const folder = within(screen.getByRole("complementary")).getByRole("button", { name: "Gateway" })
  await user.click(folder)
  expect(within(folder).getByLabelText("Waiting for input")).toBeVisible()
  await user.keyboard("{Escape}")
  expect(await button("Projects and chats")).toHaveFocus()
})

it("sends search terms only in bodies and pages search results and sidebar threads on demand", async () => {
  data.next.p = "more"
  handle = (url, _, body) => {
    if (url.endsWith("/threads/search")) {
      const title = body.q ? body.cursor ? "Key rotation" : "Key handler" : "Older"
      return Response.json({ items: [{ ...row, threadId: title, title }], next: body.q && !body.cursor ? "next" : null })
    }
  }
  render(<App />)
  await click("Load older chats in Gateway")
  await button(/Older/)
  await click("Search chats")
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Key" } })
  await button(/Key handler/)
  await click("Load more results")
  await button(/Key rotation/)
  expect(requests.filter(r => r.url.endsWith("/search")).map(r => r.body)).toEqual([
    { q: "", cursor: "more" }, { q: "Key" }, { q: "Key", cursor: "next" },
  ])
  expect(requests.some(r => r.url.includes("Key"))).toBe(false)
})

it("applies buffered changes once and resyncs on a gap", async () => {
  const { useWorkspace } = await import("../../src/web/workspace")
  const pending = Promise.withResolvers<Response>()
  handle = url => url.startsWith("/api/snapshot") ? pending.promise : undefined
  const view = renderHook(() => useWorkspace(target))
  await waitFor(() => expect(snapshots()).toHaveLength(1))
  const delta = (seq: number, offset: number, text: string): Envelope => ({
    generation: "g", seq, change: { type: "delta", target, turnId: "turn", itemId: "item",
      kind: "agentMessage", field: "text", offset, delta: text },
  })
  const seq8 = delta(8, 0, "hel")
  const seq9 = delta(9, 3, "lo")
  for (const event of [delta(7, 0, "skip"), seq8, seq8, seq9]) sockets[0].emit(event)
  pending.resolve(Response.json({ ...data, target }))
  await waitFor(() => expect(view.result.current.snapshot?.turns.items[0]?.items[0]?.text).toBe("hello"))
  handle = () => undefined
  data.seq = 11
  act(() => sockets[0].emit(delta(11, 6, "!")))
  await waitFor(() => expect(view.result.current.snapshot?.seq).toBe(11))
  expect(snapshots()).toHaveLength(2)
  data.generation = "new"
  act(() => sockets[0].emit({ ...seq8, generation: "new" }))
  await waitFor(() => expect(view.result.current.snapshot?.generation).toBe("new"))
  expect(sockets).toHaveLength(1)
})

it("falls back to Add project after live removal of the selected project", async () => {
  history.replaceState(null, "", link)
  render(<App />)
  await screen.findByRole("heading", { name: "Backups" })
  data.projects = []
  data.summaries = []
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "projects", projects: [] } }))
  expect(await screen.findByRole("heading", { name: "Add project" })).toBeVisible()
  expect(localStorage.getItem("selection")).toBeNull()
})

it("retains stale content, disables mutations, refreshes on focus and clears revoked sessions", async () => {
  render(<App />)
  await button(/Backups/)
  fireEvent.focus(window)
  await waitFor(() => expect(snapshots()).toHaveLength(2))
  act(() => sockets[0].close())
  expect(await screen.findByText(/stale/i)).toBeVisible()
  expect(await button(/Backups/)).toBeVisible()
  for (const add of screen.getAllByRole("button", { name: "Add project" })) expect(add).toBeDisabled()
  signedIn = false
  fireEvent(window, new Event("online"))
  expect(await screen.findByLabelText("Owner password")).toBeVisible()
  expect(screen.queryByText("Backups")).toBeNull()
})

it("shows SSH setup guidance and lets the owner explicitly retry the runtime", async () => {
  data.runtime = { generation: null, message: "Sign in over SSH" }
  handle = url => {
    if (url === "/api/runtime/retry") {
      data.runtime = { generation: "g", message: "Connected" }
      return Response.json(data.runtime)
    }
  }
  render(<App />)
  expect(await screen.findByText(/Sign in over SSH/)).toBeVisible()
  await click("Retry Codex")
  expect(await button("New chat in Gateway")).toBeEnabled()
  expect(requests.find(r => r.url.endsWith("/retry"))).toMatchObject({ method: "POST", csrf: "secret" })
})

it("retains the title of a selected search result outside the first page after refreshing", async () => {
  data.summaries = []
  data.next.p = "more"
  handle = url => url.endsWith("/threads/search") ? Response.json({ items: [row], next: null }) : undefined
  render(<App />)
  await screen.findByRole("heading", { name: "Choose a project" })
  await click("Search chats")
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Back" } })
  await click(/Backups/)
  expect(await screen.findByRole("heading", { name: "Backups" })).toBeVisible()
  await waitFor(() => expect(localStorage.getItem("selection")).toBe(JSON.stringify(target)))
  expect(sockets).toHaveLength(1)
})

it("ignores older turns which resolve after a navigation and keeps a newer live turn during paging", async () => {
  const { useWorkspace } = await import("../../src/web/workspace")
  data.turns.next = "opaque+cursor"
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  handle = url => url.endsWith("/threads/t?cursor=opaque%2Bcursor") ? first.promise : undefined
  const view = renderHook(({ selected }: { selected?: typeof target }) => useWorkspace(selected),
    { initialProps: { selected: target } as { selected?: typeof target } })
  await waitFor(() => expect(view.result.current.connection).toBe("connected"))
  const paging = view.result.current.loadTurns()
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "turn", target,
    turn: { id: "latest", items: [], state: "inProgress" }, updatedAt: 14 } }))
  await act(async () => {
    first.resolve(Response.json({ items: [{ id: "older", state: "completed", items: [] }], next: "last" }))
    await paging
  })
  expect(view.result.current.snapshot?.turns.items.map(t => t.id)).toEqual(["latest", "older"])
  handle = url => url.endsWith("/threads/t?cursor=last") ? second.promise : undefined
  const late = view.result.current.loadTurns()
  view.rerender({})
  await waitFor(() => expect(view.result.current.snapshot?.target).toBeNull())
  await act(async () => {
    second.resolve(Response.json({ items: [{ id: "late", state: "completed", items: [] }], next: null }))
    await late
  })
  expect(view.result.current.snapshot?.turns.items).toHaveLength(0)
})

it("stops a delayed search from posting after the connection drops", async () => {
  render(<App />)
  await screen.findByRole("heading", { name: "Choose a project" })
  await click("Search chats")
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Private" } })
  act(() => sockets[0].close())
  await screen.findByText(/stale/i)
  await act(() => new Promise(resolve => setTimeout(resolve, 250)))
  expect(requests.some(r => r.url.endsWith("/search"))).toBe(false)
})

it("sends only target IDs when the caller uses a full sidebar row", async () => {
  const { useWorkspace } = await import("../../src/web/workspace")
  renderHook(() => useWorkspace(row))
  await waitFor(() => expect(snapshots()).toHaveLength(1))
  expect(snapshots()[0].url).toBe("/api/snapshot?projectId=p&threadId=t")
})

it("ignores an empty device ID before making a snapshot request", async () => {
  localStorage.setItem("selection", JSON.stringify({ projectId: "p", threadId: "" }))
  render(<App />)
  await screen.findByRole("heading", { name: "Choose a project" })
  expect(snapshots().map(r => r.url)).toEqual(["/api/snapshot"])
})

it("shows off-page unread results on the phone, folder and older page until another device reads them", async () => {
  mobile = true
  data.summaries = []
  data.next.p = "older"
  data.unread = [{ ...target, turnId: "done" }]
  const older = { ...target, title: "Backups", state: "idle", updatedAt: 123 }
  handle = url => url.endsWith("/threads/search") ? Response.json({ items: [older], next: null }) : undefined
  render(<App />)
  await screen.findByRole("heading", { name: "Choose a project" })
  const toggle = await button("Projects and chats")
  expect(toggle).toHaveAccessibleDescription("Unread result")
  fireEvent.click(toggle)
  const folder = within(screen.getByRole("complementary")).getByRole("button", { name: "Gateway" })
  fireEvent.click(folder)
  expect(within(folder).getByLabelText("Unread result")).toBeVisible()
  fireEvent.click(folder)
  await waitFor(() => expect(snapshots()).toHaveLength(2))
  await click("Load older chats in Gateway")
  expect(await button(/Backups.*Unread result/)).toBeVisible()
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "read", target, turnId: "done" } }))
  expect(screen.queryByLabelText("Unread result")).toBeNull()
  await click("Close sidebar")
  expect(await button("Projects and chats")).not.toHaveAccessibleDescription("Unread result")
})

it("keeps off-page approval attention independent of waiting and unread", async () => {
  mobile = true
  const notice = { id: crypto.randomUUID(), target, turnId: "done", reason: "missingChoices" as const, count: 1, dismissed: false }
  data.notices = [notice]
  data.summaries = [{ ...row, threadId: "waiting", title: "Waiting" }]
  data.unread = [{ ...target, turnId: "done" }]
  data.next.p = "older"
  const lost = Promise.withResolvers<Response>()
  handle = url => {
    if (url.endsWith("/threads/search")) return Response.json({ items: [{ ...row, state: "idle" }], next: null })
    if (url === "/api/notices/dismiss") return lost.promise
  }
  render(<App />)
  expect(await screen.findByRole("img", { name: "Approval unavailable" })).toBeVisible()
  const toggle = await button("Projects and chats")
  expect(toggle).toHaveAccessibleDescription(/Waiting for input.*Approval unavailable/)
  fireEvent.click(toggle)
  expect(await button("Close sidebar")).toHaveFocus()
  const folder = within(screen.getByRole("complementary")).getByRole("button", { name: "Gateway" })
  expect(within(folder).getByLabelText("Approval unavailable")).toBeVisible()
  fireEvent.click(folder)
  expect(within(folder).getByLabelText("Waiting for input")).toBeVisible()
  expect(within(folder).getByLabelText("Approval unavailable")).toBeVisible()
  fireEvent.click(folder)
  await waitFor(async () => expect(await button("Load older chats in Gateway")).toBeEnabled())
  await click("Load older chats in Gateway")
  const older = await button(/Backups.*Unread result/)
  expect(within(older).getByLabelText("Approval unavailable")).toBeVisible()
  expect(within(folder).queryByLabelText("Approval unavailable")).toBeNull()
  expect(screen.getByLabelText("Waiting for input")).toBeVisible()
  fireEvent.click(older)
  const dismiss = await button("Dismiss warning")
  const before = snapshots().length
  fireEvent.click(dismiss)
  expect(dismiss).toBeDisabled()
  expect(await button("See details")).toBeVisible()
  await act(async () => lost.reject(new Error("lost")))
  await waitFor(() => expect(snapshots()).toHaveLength(before + 1))
  await waitFor(() => expect(dismiss).toBeEnabled())
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "noticeDismissed", id: notice.id } }))
  expect(screen.queryByLabelText("Approval unavailable")).toBeNull()
  expect(screen.queryByText("See details")).toBeNull()
  expect(screen.getByText(/Codex didn’t specify/)).toBeVisible()
  expect(await button("Projects and chats")).toHaveAccessibleDescription("Waiting for input")
  expect(requests.filter(r => r.url === "/api/notices/dismiss")).toEqual([
    { url: "/api/notices/dismiss", method: "POST", body: { id: notice.id, target }, csrf: "secret" },
  ])
  expect(requests.some(r => r.url === "/api/answers")).toBe(false)
})

it("marks a closed desktop sidebar and keeps service warnings outside the selected conversation", async () => {
  const warning = { id: crypto.randomUUID(), target: null, turnId: null, reason: "unassigned" as const, count: 1, dismissed: false }
  data.notices = [warning, { ...warning, id: crypto.randomUUID(), target, turnId: "t", reason: "uncertain" }]
  render(<App />)
  const explanation = /couldn’t match an approval request/
  expect(await screen.findByText(explanation)).toBeVisible()
  await click(/Backups/)
  expect(within(await screen.findByRole("article")).queryByText(explanation)).toBeNull()
  expect(screen.getByText(explanation)).toBeVisible()
  await click("Close sidebar")
  const toggle = await button("Open sidebar")
  expect(toggle).toHaveFocus()
  expect(within(toggle).getByLabelText("Approval unavailable")).toBeVisible()
  act(() => sockets[0].close())
  for (const dismiss of screen.getAllByRole("button", { name: "Dismiss warning" })) expect(dismiss).toBeDisabled()
})

it("keeps a replacement service count active while an older dismissal expires", async () => {
  const old = { id: crypto.randomUUID(), target: null, turnId: null, reason: "overflow" as const, count: 2, dismissed: false }
  const replacement = { ...old, id: crypto.randomUUID(), count: 3 }
  data.notices = [old]
  const stale = Promise.withResolvers<Response>()
  handle = url => url === "/api/notices/dismiss" ? stale.promise : undefined
  render(<App />)
  await click("Dismiss warning")
  expect(await button("Dismiss warning")).toBeDisabled()
  data.notices = [replacement]
  fireEvent.focus(window)
  expect(await screen.findByText(/3 earlier warnings/)).toBeVisible()
  expect(await button("Dismiss warning")).toBeEnabled()
  await act(async () => stale.resolve(error(409, "Expired")))
  await waitFor(() => expect(snapshots()).toHaveLength(3))
  expect(await button("Dismiss warning")).toBeEnabled()
  expect(requests.filter(r => r.url === "/api/notices/dismiss").map(r => r.body)).toEqual([{ id: old.id, target: null }])
})

it("applies the newest unread marker when a paginated response races a read", async () => {
  const { useWorkspace } = await import("../../src/web/workspace")
  setNonce(session.csrfToken)
  const delay = Promise.withResolvers<Response>()
  data.summaries = []
  data.next.p = "older"
  data.unread = [{ ...target, turnId: "done" }]
  handle = url => url.endsWith("/threads/search") ? delay.promise : undefined
  const view = renderHook(() => useWorkspace(target))
  await waitFor(() => expect(view.result.current.connection).toBe("connected"))
  const paging = view.result.current.loadThreads("p")
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "read", target, turnId: "done" } }))
  await act(async () => {
    delay.resolve(Response.json({ items: [{ ...target, title: "Backups", state: "idle", updatedAt: 123 }], next: null }))
    await paging
  })
  expect(view.result.current.snapshot?.unread).toEqual([])
  expect(view.result.current.snapshot?.summaries[0]).toMatchObject({ unread: false })
  act(() => sockets[0].emit({ generation: "g", seq: 9, change: { type: "turn", target,
    turn: { id: "new", items: [], state: "completed" }, updatedAt: 124 } }))
  expect(view.result.current.snapshot?.unread).toEqual([{ ...target, turnId: "new" }])
  expect(view.result.current.snapshot?.summaries[0]).toMatchObject({ unread: true, unreadTurnId: "new" })
})

it("keeps the stale banner and disables changes until the reconnect snapshot finishes", async () => {
  mobile = true
  render(<App />)
  await screen.findByRole("heading", { name: "Choose a project" })
  const delay = Promise.withResolvers<Response>()
  handle = url => url.startsWith("/api/snapshot") ? delay.promise : undefined
  act(() => sockets[0].close())
  await screen.findByText(/stale/i)
  fireEvent(window, new Event("online"))
  await waitFor(() => expect(snapshots()).toHaveLength(2))
  expect(screen.getByText(/stale/i)).toBeVisible()
  expect(await button("Add project")).toBeDisabled()
  await act(async () => delay.resolve(Response.json(data)))
  expect(screen.queryByText(/stale/i)).toBeNull()
  expect(await button("Add project")).toBeEnabled()
})

it("keeps the chooser connected during a thread-only failure and retries history on demand", async () => {
  let failed = true
  handle = url => failed && url.startsWith("/api/snapshot?") ? error(503, "History unavailable") : undefined
  history.replaceState(null, "", link)
  render(<App />)
  expect(await screen.findByText(/History unavailable/)).toBeVisible()
  expect(sockets[0].readyState).toBe(1)
  expect(screen.queryByLabelText("Message Codex")).toBeNull()
  failed = false
  await click("Retry history")
  await screen.findByLabelText("Message Codex")
  expect(screen.queryByText(/History unavailable/)).toBeNull()
  failed = true
  fireEvent(window, new Event("focus"))
  await button("Retry history")
  expect(screen.queryByLabelText("Message Codex")).toBeNull()
  await click("New chat in Gateway")
  await screen.findByLabelText("Message Codex")
  expect(screen.queryByText(/History unavailable/)).toBeNull()
  expect(sockets).toHaveLength(1)
})

it("retains a competing edit and requires explicit overwrite of the latest title", async () => {
  history.replaceState(null, "", link)
  data.selectedName = { ...target, title: "Backups", nativeName: null }
  const current = { ...target, title: "Remote", nativeName: "Remote" }
  handle = (url, _, body) => url.endsWith("/threads/rename")
    ? Response.json(body.expectedName === null ? { status: "conflict", current }
      : body.expectedName === "Remote" ? { status: "conflict", current: { ...target, title: "Later", nativeName: "Later" } }
      : { status: "saved", current: { ...target, title: body.name, nativeName: body.name } }) : undefined
  render(<App />)
  await click("Rename conversation")
  const input = screen.getByDisplayValue("Backups")
  fireEvent.change(input, { target: { value: "  " } })
  expect(await button("Save")).toBeDisabled()
  fireEvent.change(input, { target: { value: "Mine" } })
  fireEvent.keyDown(input, { key: "Enter", isComposing: true })
  expect(requests.some(r => r.url.endsWith("/rename"))).toBe(false)
  fireEvent.keyDown(input, { key: "Enter" })
  await button("Save over newer name")
  expect(input).toHaveValue("Mine")
  fireEvent.keyDown(input, { key: "Enter" })
  expect(requests.filter(r => r.url.endsWith("/rename"))).toHaveLength(1)
  await click("Save over newer name")
  await screen.findByText("Later")
  await click("Save over newer name")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(requests.filter(r => r.url.endsWith("/rename")).at(-1)?.body)
    .toEqual({ ...target, name: "Mine", expectedName: "Later" })
})

it("discards a late search page after an off-page rename", async () => {
  history.replaceState(null, "", link)
  data.summaries = []
  data.selectedName = { ...target, title: "Old title", nativeName: "Old title" }
  const stale = Promise.withResolvers<Response>()
  let reads = 0
  handle = (url, _, body) => url.endsWith("/search") ? body.cursor ? stale.promise :
    Response.json({ items: [], next: ++reads === 1 ? "more" : null }) : undefined
  render(<App />)
  await screen.findByRole("main")
  await button("New chat in Gateway")
  await click("Search chats")
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Old" } })
  await click("Load more results")
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "name",
    value: { ...target, title: "Fresh title", nativeName: "Fresh title" } } }))
  await screen.findByText("No matching chats")
  await act(async () => stale.resolve(Response.json({ items: [{ ...row, title: "Old title" }], next: null })))
  await screen.findByText("No matching chats")
  expect(screen.queryByRole("button", { name: /Old title/ })).toBeNull()
  expect(screen.getByRole("heading", { name: "Fresh title" })).toBeVisible()
})

it("requires review even if the native name changes back and returns focus on cancel", async () => {
  history.replaceState(null, "", link)
  data.selectedName = { ...target, title: "Backups", nativeName: null }
  render(<App />)
  const pencil = await button("Rename conversation")
  fireEvent.click(pencil)
  const input = screen.getByDisplayValue("Backups")
  fireEvent.change(input, { target: { value: "Mine" } })
  function change(seq: number, title: string, nativeName: string | null) {
    act(() => sockets[0].emit({ generation: "g", seq, change: { type: "name", value: { ...target, nativeName, title } } }))
  }
  change(8, "Other preview", null)
  expect(await button("Save")).toBeEnabled()
  change(9, "Remote", "Remote")
  await button("Save over newer name")
  change(10, "Other preview", null)
  fireEvent.keyDown(input, { key: "Enter" })
  expect(requests.some(r => r.url.endsWith("/rename"))).toBe(false)
  await click("Cancel")
  expect(pencil).toHaveFocus()
  await click("Rename conversation")
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(pencil).toHaveFocus()
})

it("preserves the edit and rechecks uncertain delivery without replay", async () => {
  history.replaceState(null, "", link)
  data.selectedName = { ...target, title: "Backups", nativeName: null }
  handle = url => {
    if (url.endsWith("/rename")) {
      data.selectedName = { ...target, title: "Updated", nativeName: "Updated" }
      return Response.json({status:"uncertain"})
    }
  }
  render(<App />)
  await click("Rename conversation")
  fireEvent.change(screen.getByDisplayValue("Backups"), { target: { value: "Mine" } })
  await click("Save")
  await screen.findByText(/Delivery uncertain/)
  await screen.findByRole("heading", { name: "Updated" })
  act(() => sockets[0].close())
  expect(await button("Save over newer name")).toBeDisabled()
  data.selectedName = { ...target, title: "Reconnected", nativeName: "Reconnected" }
  act(() => window.dispatchEvent(new Event("online")))
  await screen.findByRole("heading", { name: "Reconnected" })
  expect(sockets).toHaveLength(2)
  expect(await button("Save over newer name")).toBeEnabled()
  expect(screen.getByDisplayValue("Mine")).toBeVisible()
  expect(requests.filter(r => r.url.endsWith("/rename"))).toHaveLength(1)
})

it("keeps rename hidden for an unsent or rejected first message", async () => {
  handle = (url, _, body) => url === "/api/turns" ? Response.json({
    opId: body.opId, projectId: "p", threadId: "created", firstSend: true, state: "rejected",
  }) : undefined
  render(<App />)
  await click("New chat in Gateway")
  expect(screen.queryByLabelText("Rename conversation")).toBeNull()
  fireEvent.change(screen.getByLabelText("Message Codex"), { target: { value: "Hello" } })
  await click("Send message")
  await button("Retry")
  expect(screen.queryByLabelText("Rename conversation")).toBeNull()
})

it("applies newer reviewer intent from another device while composing", async () => {
  history.replaceState(null, "", link)
  render(<App />)
  const editor = await screen.findByLabelText("Message Codex")
  fireEvent.change(editor, { target: { value: "kept" } })
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "reviewer", target,
    value: { choice: "auto_review", revision: 2, observed: "user", availability: "supported" } } }))
  expect(screen.getByRole("checkbox", { name: "Approve for me" })).toBeChecked()
  expect(editor).toHaveValue("kept")
})

it("keeps a draft mounted and restores the gear after Settings and browser Back", async () => {
  render(<App />)
  await click("New chat in Gateway")
  const text = await screen.findByLabelText("Message Codex")
  fireEvent.change(text, { target: { value: "kept" } })
  const gear = await button("Settings")
  fireEvent.click(gear)
  expect(text.closest("[inert]")).toBeTruthy()
  expect(location.hash).toBe("")
  await click("About")
  history.back()
  await waitFor(() => expect(gear).toHaveFocus())
  expect(screen.getByLabelText("Message Codex")).toBe(text)
  expect(text).toHaveValue("kept")
})

it("uses phone detail then list then workspace and restores the drawer toggle", async () => {
  mobile = true
  render(<App />)
  await click("Projects and chats")
  await click("Settings")
  await click("Appearance")
  expect(screen.getByLabelText("Appearance")).toBeVisible()
  await click("Back to Settings")
  await button("Installed plugins")
  await click("Back to chat")
  await waitFor(() => expect(screen.getByRole("button", { name: "Projects and chats" })).toHaveFocus())
})

it("groups global warnings and opens the first active detail until explicit dismissal", async () => {
  const warning = () => ({ id: crypto.randomUUID(), target: null, turnId: null, dismissed: false,
    count: 1, reason: "unassigned" as const })
  const first = warning(), second = warning()
  data.notices = [first, second]
  handle = url => url === "/api/notices/dismiss" ? empty() : undefined
  render(<App />)
  await click("Settings")
  expect(screen.getAllByRole("button", { name: "See details" })).toHaveLength(1)
  await click("See details")
  await waitFor(() => expect(document.getElementById("approval-warning-" + first.id)).toHaveFocus())
  await click("Dismiss warning")
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "noticeDismissed", id: first.id } }))
  expect(document.getElementById("approval-warning-" + second.id)).toBeVisible()
})

it("preserves the phone list when rotating across the desktop breakpoint", async () => {
  let resize!: () => void
  const viewport = { matches: false, addEventListener(_: string, cb: () => void) { resize = cb }, removeEventListener() {} }
  vi.stubGlobal("matchMedia", () => viewport)
  render(<App />)
  await click("Settings")
  viewport.matches = true
  act(() => resize())
  await click("Back to Settings")
  await button("Appearance")
  await click("Subscription")
  viewport.matches = false
  act(() => resize())
  fireEvent.keyDown(await screen.findByRole("heading", { name: "Settings" }), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("region", { name: "Settings" })).toBeNull())
})

it("restores images and text after settings and clears the private view on revocation", async () => {
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL() { return "blob:test" }
    static override revokeObjectURL() {}
  })
  render(<App />)
  await click("New chat in Gateway")
  fireEvent.change(await screen.findByLabelText("Message Codex"), { target: { value: "private" } })
  fireEvent.change(screen.getByLabelText("Choose images"), { target: { files: [new File(["x"], "test.png", { type: "image/png" })] } })
  await click("Settings")
  await click("Back to chat")
  expect(await button("Remove test.png")).toBeEnabled()
  expect(screen.getByLabelText("Message Codex")).toHaveValue("private")
  await click("Settings")
  await click("About")
  fireEvent(window, new Event("offline"))
  const panel = within(screen.getByRole("region", { name: "Settings" }))
  expect(await panel.findByText("Disconnected")).toBeVisible()
  expect(screen.getByText(/Last known/)).toBeVisible()
  fireEvent(window, new Event("sessionexpired"))
  expect(await screen.findByLabelText("Owner password")).toBeVisible()
  expect(screen.queryByLabelText("Message Codex")).toBeNull()
})

it.each([true, false])("revalidates Review after popstate (resolved %s) without submitting", async resolved => {
  const key = { ...target, generation: "g", requestId: 1, token: crypto.randomUUID() }
  data.pending = [{ ...key, kind: "file", text: "question", turnId: "turn", scope: { itemId: "a", startedAtMs: 1 },
    decisions: ["accept"] }]
  render(<App />)
  await click("Settings")
  await click("Review")
  if (resolved) act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "resolved", key } }))
  await waitFor(() => expect(screen.queryByRole("region", { name: "Settings" })).toBeNull())
  if (resolved) expect(location.hash).toBe("")
  else await waitFor(() => expect(document.getElementById("request-" + key.token)).toHaveFocus())
  expect(requests.some(r => r.url === "/api/answers")).toBe(false)
})

it("skips the phone list on desktop browser Back after widening a detail", async () => {
  let resize!: () => void
  const viewport = { matches: true, addEventListener(_: string, cb: () => void) { resize = cb }, removeEventListener() {} }
  vi.stubGlobal("matchMedia", () => viewport)
  render(<App />)
  await click("Projects and chats")
  await click("Settings")
  await click("Appearance")
  viewport.matches = false
  act(() => resize())
  history.back()
  await waitFor(() => expect(screen.queryByRole("region", { name: "Settings" })).toBeNull())
})

it("allows manual generation without automation and cancels on Escape", async () => {
  history.replaceState(null, "", link)
  data.selectedName = { ...target, title: "Backups", nativeName: null }
  data.titlesAvailable = true
  data.summaries = []
  data.turns.items = [{ id: "done", state: "completed", items: [] }]
  const late = Promise.withResolvers<Response>()
  handle = url => url.endsWith("/suggest-title") ? late.promise : url.endsWith("/cancel-title") ? empty() : undefined
  render(<App />)
  await click("Rename conversation")
  await click("Generate title")
  const job = requests.find(r => r.url.endsWith("/suggest-title"))!
  expect(job.body).toEqual({ ...target, expectedName: null, requestId: expect.any(String) })
  expect(job.csrf).toBe("secret")
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }))
  expect(requests.find(r => r.url.endsWith("/cancel-title"))?.body).toEqual({ ...target, requestId: job.body.requestId })
  await act(async () => late.resolve(Response.json({ status: "suggested", title: "Late reply" })))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(requests.some(r => r.url.endsWith("/rename"))).toBe(false)
})

it.each(["unavailable", "busy", "failed"])("keeps plain rename available when generation is %s", async reason => {
  history.replaceState(null, "", link)
  data.selectedName = { ...target, title: "Backups", nativeName: null }
  data.titlesAvailable = reason !== "unavailable"
  data.summaries = []
  data.turns.items = [{ id: "turn", state: reason === "busy" ? "inProgress" : "failed", items: [] }]
  render(<App />)
  await click("Rename conversation")
  expect(await button("Generate title")).toBeDisabled()
  expect(within(screen.getByRole("dialog")).getByText(reason === "failed" ? /successful/ : new RegExp(reason, "i"))).toBeVisible()
  expect(await button("Save")).toBeEnabled()
})

it("keeps a live rename newer than a delayed conflict response", async () => {
  history.replaceState(null, "", link)
  data.selectedName = { ...target, title: "Backups", nativeName: null }
  const late = Promise.withResolvers<Response>()
  handle = url => url.endsWith("/threads/rename") ? late.promise : undefined
  render(<App />)
  await click("Rename conversation")
  fireEvent.change(screen.getByDisplayValue("Backups"), { target: { value: "Mine" } })
  await click("Save")
  act(() => sockets[0].emit({ generation: "g", seq: 8, change: { type: "name",
    value: { ...target, title: "Latest", nativeName: "Latest" } } }))
  await act(async () => late.resolve(Response.json({ status: "conflict",
    current: { ...target, title: "Earlier", nativeName: "Earlier" } })))
  expect(within(screen.getByRole("dialog")).getByText("Latest")).toBeVisible()
  expect(screen.getByDisplayValue("Mine")).toBeVisible()
  await click("Use newer name")
  expect(screen.getByDisplayValue("Latest")).toBeVisible()
})
