import { expect, test } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const base = "https://pages.test/CodexWebUI/"
const repo = "https://github.com/Odiobill/CodexWebUI"
const files = ["boop.wav", "icon-192.png", "index.html", "landscape.svg", "site.css", "site.js", "waves.svg", "workspace.png"]
let temp: string
let output: string

test.beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), "landing-"))
  output = join(temp, "dist/pages")
  execFileSync(process.execPath, [resolve("scripts/build-pages.mjs")], { cwd: temp })
  expect(readdirSync(output).sort()).toEqual(files)
})

test.afterAll(() => {
  if (temp) rmSync(temp, { recursive: true, force: true })
})

test.beforeEach(async ({ page }) => {
  await page.route("**/*", async route => {
    const url = route.request().url()
    const file = url === base ? "index.html" : url.slice(base.length)
    expect(url.startsWith(base) && files.includes(file), url).toBe(true)
    await route.fulfill({ path: join(output, file) })
  })
})

test("project page loads locally and fits narrow screens", async ({ page }) => {
  await page.goto(base)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Close your laptop. Codex keeps coding.")
  await expect(page.getByRole("link", { name: /Get started/ })).toHaveAttribute("href", repo + "/blob/main/docs/operations.md")
  await expect(page.getByRole("link", { name: /GitHub/ })).toHaveAttribute("href", repo)
  expect(await page.evaluate(() => Array.from(document.images).every(image => image.naturalWidth > 0))).toBe(true)
  for (const link of await page.locator('a[href^="#"]').all()) {
    await expect(page.locator((await link.getAttribute("href"))!)).toHaveCount(1)
  }
  for (const width of [page.viewportSize()!.width, 320]) {
    await page.setViewportSize({ width, height: 814 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test("keyboard users can choose how to open the workspace", async ({ page }) => {
  await page.goto(base)
  for (const [name, hint] of [["Android", "menu"], ["Desktop", "own window"], ["Browser", "HTTPS"], ["iPhone", "Safari"]]) {
    const button = page.getByRole("button", { name, exact: true })
    await button.press("Enter")
    await expect(page.getByText("Open your own HTTPS workspace first.")).toBeVisible()
    await expect(button).toHaveAttribute("aria-pressed", "true")
    await expect(page.locator(".guide [aria-pressed=true]")).toHaveCount(1)
    await expect(page.locator(".guide p:visible")).toContainText(hint)
  }
})

test("Boop only plays on request and recovers after a failed load", async ({ page }) => {
  let loads = 0
  const pending = Promise.withResolvers<void>()
  await page.route(base + "boop.wav", async route => {
    if (++loads === 1) return route.abort()
    await pending.promise
    await route.fallback()
  })
  await page.addInitScript(() => {
    const prototype = AudioBufferSourceNode.prototype
    const { start, stop } = prototype
    prototype.start = function () {
      start.call(this)
      console.log("started", this.buffer?.duration, this.context.state)
    }
    prototype.stop = function () {
      stop.call(this)
      console.log("stopped")
    }
  })
  const events: string[] = []
  page.on("console", message => {
    if (/^(started|stopped)/.test(message.text())) events.push(message.text())
  })
  await page.goto(base)
  expect(loads).toBe(0)
  const hero = page.getByRole("button", { name: "Hear the Boop" })
  const panel = page.getByRole("button", { name: "Boop!", exact: true })
  await hero.click()
  await expect(page.locator(".hero [role=status]")).toContainText("try again")
  await panel.click()
  await expect.poll(() => loads).toBe(2)
  await hero.click()
  expect(events).toEqual([])
  pending.resolve()
  await expect.poll(() => events[0]).toMatch(/^started 0\.45 running/)
  await expect(page.locator(".hero [role=status]")).toBeEmpty()
  await panel.click()
  await expect.poll(() => events.filter(event => event.startsWith("started")).length).toBe(2)
  await hero.click()
  await expect.poll(() => events.slice(-3)).toEqual(["started 0.45 running", "stopped", "started 0.45 running"])
  expect(loads).toBe(2)
  expect(await hero.evaluate(button => button.getAnimations().length)).toBe(0)
  await expect.poll(() => events.length).toBe(5)
})
