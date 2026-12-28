import { expect, test } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const base = "https://pages.test/CodexWebUI/"
const repo = "https://github.com/Odiobill/CodexWebUI"
const files = ["icon-192.png", "index.html", "landscape.svg", "site.css", "waves.svg", "workspace.png"]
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
