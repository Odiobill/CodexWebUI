// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { request } from "../../src/web/client"
import { App } from "../../src/web/App"

const path = "/artifacts/" + "a".repeat(32)
const api = "/api" + path
const session = { id: "owner", expiresAt: Date.now() + 30 * 86400000, csrfToken: "test" }
const file = { name: "notes.txt", kind: "text", text: "<private>" }
const fetcher = vi.fn<typeof fetch>()
const socket = vi.fn()

beforeEach(() => {
  history.replaceState(null, "", path)
  vi.stubGlobal("fetch", fetcher)
  vi.stubGlobal("WebSocket", socket)
  fetcher.mockImplementation(async url => Response.json(url === "/api/session" ? session : file))
})
afterEach(() => {
  cleanup()
  history.replaceState(null, "", "/")
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

async function login() {
  const input = await screen.findByLabelText("Owner password")
  await waitFor(() => expect(input).toBeEnabled())
  fireEvent.change(input, { target: { value: "password" } })
  fireEvent.click(screen.getByText("Sign in"))
}

it("reauthenticate without entering the workspace", async () => {
  localStorage.setItem("selection", "previous")
  sessionStorage.setItem("operations", "pending")
  fetcher.mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json(session))
  render(<App />)
  await login()
  await waitFor(() => expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/session", "/api/login", api]))
  await login()
  expect(await screen.findByText(file.text)).toBeVisible()
  fireEvent(window, new Event("sessionexpired"))
  expect(screen.queryByText(file.text)).toBeNull()
  expect(location.pathname).toBe(path)
  expect(localStorage.getItem("selection")).toBe("previous")
  expect(sessionStorage.getItem("operations")).toBe("pending")
  expect(socket).not.toHaveBeenCalled()
})

it.each(["?return=https://example.test", "#/p/project/t/thread", "/extra"])("rejects bookmark suffix %s", suffix => {
  history.replaceState(null, "", path + suffix)
  render(<App />)
  expect(screen.getByRole("alert")).toBeVisible()
  expect(fetcher).not.toHaveBeenCalled()
})

it("clears the document before caching and revalidates before restoring", async () => {
  render(<App />)
  await screen.findByText(file.text)
  fireEvent(window, new PageTransitionEvent("pagehide", { persisted: true }))
  expect(screen.queryByText(file.text)).toBeNull()
  fetcher.mockResolvedValueOnce(Response.json({}, { status: 401 }))
  fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }))
  await waitFor(() => expect(screen.getByLabelText("Owner password")).toBeEnabled())
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/session", api, "/api/session"])
})

it("expires an idle document without waiting for another read", async () => {
  vi.useFakeTimers()
  try {
    fetcher.mockResolvedValueOnce(Response.json({ ...session, expiresAt: Date.now() + 5000 }))
    await act(async () => { render(<App />) })
    expect(screen.getByText(file.text)).toBeVisible()
    act(() => vi.advanceTimersByTime(5001))
    expect(screen.queryByText(file.text)).toBeNull()
    expect(screen.getByLabelText("Owner password")).toBeEnabled()
  } finally { vi.useRealTimers() }
})

it("retries temporary errors, reads fresh text and handles blocked clipboard", async () => {
  fetcher.mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json({ message: "Retry shortly", retryable: true }, { status: 503 }))
  const first = render(<App />)
  fireEvent.click(await screen.findByText("Retry"))
  expect(await screen.findByText(file.text)).toBeVisible()
  fireEvent.click(screen.getByText("Copy link"))
  expect(await screen.findByText("Copy failed")).toBeVisible()
  first.unmount()
  fetcher.mockResolvedValueOnce(Response.json(session)).mockResolvedValueOnce(Response.json({ ...file, text: "Updated" }))
  render(<App />)
  expect(await screen.findByText("Updated")).toBeVisible()
})

it("renders GFM with inert local references, skips HTML and toggles escaped source", async () => {
  const text = "# Design\n\n|A|B|\n|-|-|\n|1|2|\n\n[Local](second.md)\n\n<script>bad()</script>"
  fetcher.mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json({ name: "design.md", kind: "markdown", text }))
  render(<App />)
  expect(await screen.findByRole("table")).toBeVisible()
  expect(screen.getByText("Local").closest("a,button")).toBeNull()
  expect(document.querySelector("script")).toBeNull()
  fireEvent.click(screen.getByText("Source"))
  expect(document.querySelector("pre")?.textContent).toBe(text)
  expect(document.querySelector("script")).toBeNull()
  fireEvent.click(screen.getByText("Rendered"))
  expect(screen.getByRole("table")).toBeVisible()
})

it("zooms a raster image", async () => {
  fetcher.mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json({ name: "drawing.png", kind: "image", dataUrl: "data:image/png;base64,AAAA" }))
  render(<App />)
  const image = await screen.findByAltText("drawing.png")
  expect(screen.getByRole("region", { name: "drawing.png" })).toContainElement(image)
  const width = image.style.width
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }))
  expect(image.style.width).not.toBe(width)
  fireEvent.click(screen.getByRole("button", { name: "Zoom out" }))
  expect(image.style.width).toBe(width)
})

it.each(["paper.pdf", "page.html"])("only offers a download for %s", async name => {
  fetcher.mockResolvedValueOnce(Response.json(session)).mockResolvedValueOnce(Response.json({ name, kind: "download" }))
  render(<App />)
  expect(await screen.findByText(name)).toBeVisible()
  expect(screen.getByText("Latest file")).toBeVisible()
  expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", api + "/download")
  expect(document.querySelector("iframe,embed,object")).toBeNull()
  expect(screen.queryByText("Open preview")).toBeNull()
})

it("requires consent and an authorized POST before mounting a sandbox", async () => {
  fetcher.mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json({ name: "demo.html", kind: "preview" }))
    .mockResolvedValueOnce(Response.json({ html: "<script>run()</script>" }))
  render(<App />)
  expect(await screen.findByText("Fixed revision")).toBeVisible()
  expect(screen.getByText(/Scripts can run/)).toBeVisible()
  expect(document.querySelector("iframe")).toBeNull()
  expect(fetcher).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText("Open preview"))
  expect(await screen.findByTitle("Isolated preview")).toHaveAttribute("sandbox", "allow-scripts")
  expect(fetcher).toHaveBeenLastCalledWith(api + "/open", expect.objectContaining({ method: "POST" }))
  fireEvent(window, new Event("sessionexpired"))
  expect(document.querySelector("iframe")).toBeNull()
})

it("cancels a pending open on pagehide and ignores its late result after restore", async () => {
  const preview = { name: "demo.html", kind: "preview" }
  const pending = Promise.withResolvers<Response>()
  fetcher.mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json(preview))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json(preview))
  render(<App />)
  fireEvent.click(await screen.findByText("Open preview"))
  const signal = fetcher.mock.calls[2][1]?.signal
  fireEvent(window, new PageTransitionEvent("pagehide", { persisted: true }))
  expect(signal?.aborted).toBe(true)
  fireEvent(window, new PageTransitionEvent("pageshow", { persisted: true }))
  await screen.findByText("Open preview")
  await act(async () => pending.resolve(Response.json({ html: "<script>run()</script>" })))
  expect(document.querySelector("iframe")).toBeNull()
  expect(screen.getByText("Open preview")).toBeEnabled()
})

it("checks expiry when the reader becomes visible after timers were suspended", async () => {
  vi.useFakeTimers()
  try {
    await act(async () => { render(<App />) })
    expect(screen.getByText(file.text)).toBeVisible()
    vi.setSystemTime(session.expiresAt + 1)
    fireEvent(document, new Event("visibilitychange"))
    expect(screen.queryByText(file.text)).toBeNull()
    expect(screen.getByLabelText("Owner password")).toBeEnabled()
  } finally { vi.useRealTimers() }
})

it("keeps the document referrer policy on GET and sends only the origin on reader POST", async () => {
  await request(api)
  await request(api + "/open", { method: "post" })
  expect(fetcher.mock.calls[0][1]?.referrerPolicy).toBeUndefined()
  expect(fetcher.mock.calls[1][1]?.referrerPolicy).toBe("strict-origin")
})
