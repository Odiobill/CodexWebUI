import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { test, signIn } from "./fixture"

test("activates only on demand and confines a script after bootstrap replacement", async ({ page, fixture }) => {
  const dir = join(fixture.root, "gateway", ".local", "visualizations", "backup")
  mkdirSync(dir, { recursive: true })
  const collector = fixture.origin + "/collector"
  const records: string[] = []
  page.on("request", r => { if (r.url().endsWith("/api/turns") || r.url().endsWith("/api/answers")) records.push(r.url()) })
  const opened: string[] = []
  page.on("request", r => { if (r.url().endsWith("/api/previews/open")) opened.push(r.url()) })
  const content = [1, 2].map(n => {
    const html = '<button onclick="this.textContent=123">Run ' + n + '</button>' +
      '<form action="' + collector + '"></form><img src="' + collector + '"><iframe src="' + collector + '"></iframe>' +
      '<script>let escaped=false;for(const read of [()=>parent.document.body,()=>document.cookie,()=>localStorage.length])' +
      '{try{read();escaped=true}catch{}};fetch("' + collector + '").catch(()=>{});' +
      'try{document.forms[0].submit()}catch{};try{top.location="' + collector + '"}catch{};' +
      'try{if(open("' + collector + '"))escaped=true}catch{};parent.postMessage({type:"answer"},"*");' +
      'document.body.append(escaped?"unsafe":"isolated");</script>'
    const file = "test-" + n + ".html"
    writeFileSync(join(dir, file), html)
    return "[[codex-web-ui-preview:" + JSON.stringify({ v: 1, file, sha256: createHash("sha256").update(html).digest("hex"),
      title: "Design " + n }) + "]]"
  })
  writeFileSync(join(fixture.root, "fake-codex.mjs.preview"), content.join("\n\n"))
  await signIn(page, fixture)
  await page.goto(fixture.origin + "/#/p/" + fixture.projectId + "/t/backup")
  await page.reload()
  const buttons = page.getByRole("button", { name: "Open preview" })
  await expect(buttons).toHaveCount(2)
  expect(opened).toHaveLength(0)
  await buttons.first().click()
  const frame = page.frameLocator("iframe").first()
  await expect(frame.locator("body")).toContainText("isolated")
  await frame.getByText("Run 1").click()
  await expect(frame.getByText("123")).toBeVisible()
  await page.getByRole("button", { name: "Expand preview" }).first().click()
  await expect(frame.getByText("123")).toBeVisible()
  await page.getByRole("button", { name: "Restore preview" }).click()
  await buttons.last().click()
  await expect(page.locator("iframe")).toHaveCount(1)
  await expect(frame.getByText("Run 2")).toBeVisible()
  await page.getByRole("button", { name: "Close preview" }).click()
  await expect(page.locator("iframe")).toHaveCount(0)
  expect(opened).toHaveLength(2)
  expect(records).toEqual([])
  expect(fixture.collected).toEqual([])
  expect(page.context().pages()).toHaveLength(1)
  await page.reload()
  await expect(buttons).toHaveCount(2)
  await expect(page.locator("iframe")).toHaveCount(0)
})

test("records the self-navigation limitation without granting access to the parent", async ({ page, fixture }) => {
  const dir = join(fixture.root, "gateway", ".local", "visualizations", "backup")
  mkdirSync(dir, { recursive: true })
  const html = '<button onclick="location.href=\'' + fixture.origin + '/collector\'">Navigate frame</button>'
  writeFileSync(join(dir, "navigation.html"), html)
  const marker = { v: 1, file: "navigation.html", sha256: createHash("sha256").update(html).digest("hex"), title: "Navigation" }
  writeFileSync(join(fixture.root, "fake-codex.mjs.preview"), "[[codex-web-ui-preview:" + JSON.stringify(marker) + "]]")
  await signIn(page, fixture)
  await page.goto(fixture.origin + "/#/p/" + fixture.projectId + "/t/backup")
  await page.reload()
  await page.getByRole("button", { name: "Open preview" }).click()
  await page.frameLocator("iframe").getByText("Navigate frame").click()
  await expect.poll(() => fixture.collected.length).toBe(1)
  await expect(page.getByRole("button", { name: "Close preview" })).toBeVisible()
  expect(page.url()).toContain("/t/backup")
  fixture.offline(true)
  await expect(page.locator("iframe")).toHaveCount(0)
})

test("clears preview bytes on offline reload and destroys the frame on revocation", async ({ page, fixture }) => {
  const dir = join(fixture.root, "gateway", ".local", "visualizations", "backup")
  mkdirSync(dir, { recursive: true })
  const html = "<h1>private-artifact-19078</h1>"
  writeFileSync(join(dir, "test.html"), html)
  const marker = { v: 1, file: "test.html", sha256: createHash("sha256").update(html).digest("hex"), title: "Test" }
  writeFileSync(join(fixture.root, "fake-codex.mjs.preview"), "[[codex-web-ui-preview:" + JSON.stringify(marker) + "]]")
  await signIn(page, fixture)
  await page.goto(fixture.origin + "/#/p/" + fixture.projectId + "/t/backup")
  await page.reload()
  const open = page.getByRole("button", { name: "Open preview" })
  await open.click()
  await expect(page.frameLocator("iframe").getByRole("heading")).toHaveText("private-artifact-19078")
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  fixture.offline(true)
  await page.reload()
  await expect(page.getByText("Connection required")).toBeVisible()
  expect(await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const key of await cache.keys()) {
        if (key.url.includes("preview") || (await (await cache.match(key))!.text()).includes("private-artifact-19078")) return true
      }
    }
    return false
  })).toBe(false)
  fixture.offline(false)
  await page.getByText("Try again").click()
  await expect(open).toBeVisible()
  await expect(page.locator("iframe")).toHaveCount(0)
  await open.click()
  await expect(page.locator("iframe")).toHaveCount(1)
  await page.context().clearCookies()
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(page.getByLabel("Owner password")).toBeVisible()
  await expect(page.locator("iframe")).toHaveCount(0)
})
