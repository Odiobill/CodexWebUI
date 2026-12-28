import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, statSync, symlinkSync, readdirSync, mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { afterEach, beforeEach, expect, it } from "vitest"
import { parsePreviews, previewLimit } from "../../src/shared/preview.js"
import { readPreview } from "../../src/server/preview-file.js"
const script = resolve("skills/codex-web-ui-visualizations/scripts/save-preview.mjs")
let cwd: string
const html = "<!doctype html><h1>Test 👋</h1>"
function save(input: string | Buffer = html, id = "t", title = "Design") {
  return spawnSync(process.execPath, [script, title], { cwd, env: { CODEX_THREAD_ID: id, PRIVATE: "secret-sentinel" },
    input, encoding: "utf8", timeout: 5000 })
}
beforeEach(() => { cwd = mkdtempSync(join(tmpdir(), "visualization-")) })
afterEach(() => rmSync(cwd, { force: true, recursive: true }))

it("creates separate private revisions consumable by the verified reader", async () => {
  const { dev, ino } = statSync(cwd, { bigint: true })
  const root = { id: "p", name: "Kit", source: cwd, path: cwd, device: String(dev), inode: String(ino) }
  const first = save()
  expect(first.status).toBe(0)
  expect(first.stdout).not.toContain(cwd)
  expect(first.stdout).not.toContain("secret-sentinel")
  const original = parsePreviews(first.stdout)[0].marker!
  const revision = parsePreviews(save("changed").stdout)[0].marker!
  expect(original.file).not.toBe(revision.file)
  expect(await readPreview(root, "t", original)).toBe(html)
  expect(await readPreview(root, "t", revision)).toBe("changed")
  expect(statSync(join(cwd, ".local/visualizations/t", original.file)).mode & 0o077).toBe(0)
})

it("fails closed on missing identity, invalid text, oversized input and symlinks", () => {
  for (const attempt of [save(html, ""), save(html, "../other"), save(Buffer.from([255])), save(html, "t", "x\ny"),
    save("x".repeat(previewLimit + 1))]) {
    expect(attempt.status).toBe(1)
    expect(attempt.stdout).toBe("")
    expect(attempt.stderr).not.toContain(cwd)
  }
  expect(readdirSync(cwd)).toEqual([])
  symlinkSync(cwd, join(cwd, ".local"))
  expect(save().status).toBe(1)
  expect(readdirSync(cwd)).toEqual([".local"])
})

it("does not overwrite a colliding revision", () => {
  const directory = join(cwd, ".local/visualizations/t")
  mkdirSync(directory, { recursive: true })
  const file = join(directory, "preview-00000000-0000-4000-8000-000000000000.html")
  writeFileSync(file, "previous")
  const mock = join(cwd, "mock.mjs")
  writeFileSync(mock, 'import crypto from "node:crypto"; import {syncBuiltinESMExports} from "node:module"; crypto.randomUUID = () => "00000000-0000-4000-8000-000000000000"; syncBuiltinESMExports()')
  const result = spawnSync(process.execPath, ["--import", mock, script, "Collision"], { cwd, input: html, env: { CODEX_THREAD_ID: "t" } })
  expect(result.status).toBe(1)
  expect(readFileSync(file, "utf8")).toBe("previous")
})
