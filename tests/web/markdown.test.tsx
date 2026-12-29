// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { AssistantMarkdown } from "../../src/web/AssistantMarkdown"

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const header = "| Check | Duration |"
const columns = header + "\r\n| :--- | ---: |"
const table = columns + "\r\n| **A** \\| B | `12s` |"

it("keeps the scroll region through partial rows and copies original source including CRLF", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal("navigator", { clipboard: { writeText } })
  const message = (value: string) => <AssistantMarkdown text={"Before 👋\r\n\r\n" + value} />
  const view = render(message(header))
  expect(screen.queryByRole("table")).toBeNull()
  view.rerender(message(columns + "\r\n| **A"))
  const region = screen.getByRole("region", { name: "Scrollable table" })
  region.scrollLeft = 100
  view.rerender(message(table + "\r\n\r\nAfter\n\n" + columns))
  expect(screen.getAllByRole("region")[0]).toBe(region)
  expect(region.scrollLeft).toBe(100)
  expect(screen.getAllByRole("columnheader", { name: "Duration" })[0]).toHaveStyle({ textAlign: "right" })
  expect(screen.getByText("A").tagName).toBe("STRONG")
  fireEvent.click(screen.getAllByRole("button", { name: "Copy table" })[0])
  expect(await screen.findByText("Copied")).toBeVisible()
  expect(writeText).toHaveBeenCalledWith(table)
})

it("keeps unsafe links, HTML, and remote images inert alongside GFM extensions", () => {
  const text = [
    "<script>unsafe()</script>", "<img src=x onerror=alert(1)>", "![a](https://bad.invalid/x)",
    "[run](javascript:alert) [encoded](javascript&#58;alert) [empty](https://) [host](https:///bad)",
    "[creds](https://user:pass@example.com) [file](file:///a) [relative](//evil) [broken](http://[)",
    "https://example.test/ok", "~~obsolete~~", "- [x] done",
  ].join("\n\n")
  const { container } = render(<AssistantMarkdown text={text} />)
  expect(container.querySelector("script,img,iframe")).toBeNull()
  expect(screen.getAllByRole("link").map(a => a.getAttribute("href"))).toEqual(["https://example.test/ok"])
  expect(screen.getByRole("link")).toHaveAttribute("rel", "noopener noreferrer")
  expect(screen.getByRole("checkbox")).toBeDisabled()
  expect(screen.getByText("obsolete").tagName).toBe("DEL")
})

it("leaves fenced examples alone and reports unavailable clipboard", async () => {
  vi.stubGlobal("navigator", {})
  render(<AssistantMarkdown text={"~~~md\n" + table + "\n~~~\n\n" + table + "\n| " + "x".repeat(9000) + " | ok |"} />)
  expect(screen.getAllByRole("table")).toHaveLength(1)
  expect(screen.getByRole("button", { name: "Copy code" })).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: "Copy table" }))
  expect(await screen.findByText("Copy failed")).toBeVisible()
})

it("activates only supported local links when an assistant message becomes final", () => {
  const text = "[Plan](a.md) [config](a.json) [escape](../a.md) [site](https://example.test/) `[code](a.md)`"
  const message = { projectId: "p", threadId: "t", turnId: "turn", itemId: "item", final: false }
  const view = render(<AssistantMarkdown text={text} />)
  expect(screen.queryByRole("button")).toBeNull()
  view.rerender(<AssistantMarkdown text={text} message={message} />)
  expect(screen.queryByRole("button")).toBeNull()
  view.rerender(<AssistantMarkdown text={text} message={{ ...message, final: true }} />)
  expect(screen.getByRole("button")).toHaveAccessibleName("Plan")
  expect(screen.getByRole("link")).toHaveAttribute("href", "https://example.test/")
})
