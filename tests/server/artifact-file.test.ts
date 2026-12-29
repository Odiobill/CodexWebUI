import { execFileSync } from "node:child_process"
import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { open } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { crc32 } from "node:zlib"
import sharp from "sharp"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { readArtifact } from "../../src/server/artifact-file.js"
import type { Registration } from "../../src/server/projects.js"

const pixel = sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } })
const png = await pixel.clone().png().toBuffer()
const zip = Buffer.from("504b0304140000000000356a9d5d8316dc8c0100000001000000010000006178" +
  "504b01021403140000000000356a9d5d8316dc8c010000000100000001000000000000000000000080010000000061" +
  "504b050600000000010001002f000000200000000000", "hex")
function chunk(type: string, data: Buffer) {
  const block = Buffer.alloc(12 + data.length)
  block.writeUInt32BE(data.length)
  block.write(type, 4)
  data.copy(block, 8)
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4)
  return Buffer.concat([png.subarray(0, 33), block, png.subarray(33)])
}

let base: string, path: string, root: Registration
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "artifact-"))
  path = join(base, "project")
  mkdirSync(join(path, "docs/sub"), { recursive: true })
  const { dev, ino } = statSync(path, { bigint: true })
  root = { id: "p", name: "Kit", source: path, path, device: String(dev), inode: String(ino) }
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

it("reads the latest pinned regular file by either spelling and rejects escapes and restricted paths", async () => {
  const file = join(path, "docs/a.md")
  writeFileSync(file, "# One")
  expect(await readArtifact(root, file)).toEqual({ name: "a.md", mime: "text/markdown", bytes: Buffer.from("# One") })
  writeFileSync(file, "# Latest")
  expect((await readArtifact(root, "docs/a.md")).bytes.toString()).toBe("# Latest")
  await expect(readArtifact({ ...root, inode: "0" }, file)).rejects.toMatchObject({ statusCode: 404 })
  mkdirSync(path + "-other")
  writeFileSync(path + "-other/a.md", "outside")
  for (const target of [path + "-other/a.md", "../project-other/a.md", path + "/docs/../docs/a.md"]) {
    await expect(readArtifact(root, target)).rejects.toThrow()
  }
  for (const name of [".hidden.md", "secrets.txt", "a.key.md", "a.svg", ".local/a.md", "vendor/a.txt"]) {
    const target = join(path, name)
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, "restricted")
    await expect(readArtifact(root, target)).rejects.toThrow()
  }
})

it("refuses symlinks at every level, hard links and FIFOs", async () => {
  const file = join(path, "docs/sub/a.md")
  writeFileSync(file, "note")
  for (const name of [file, join(path, "docs/sub"), join(path, "docs"), path]) {
    renameSync(name, name + "-old")
    symlinkSync(name + "-old", name)
    await expect(readArtifact(root, file)).rejects.toMatchObject({ statusCode: 404 })
    rmSync(name)
    renameSync(name + "-old", name)
  }
  linkSync(file, join(path, "b.md"))
  await expect(readArtifact(root, file)).rejects.toThrow()
  rmSync(file)
  execFileSync("mkfifo", [file])
  await expect(readArtifact(root, file)).rejects.toThrow()
})

it.each(["swap", "overwrite"])("rejects a mid-read %s", async kind => {
  const file = join(path, "docs/a.md")
  writeFileSync(file, "one")
  const handle = await open(file, "r")
  const prototype = Object.getPrototypeOf(handle)
  await handle.close()
  const read = prototype.read
  const spy = vi.spyOn(prototype, "read").mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
    if (kind === "swap") {
      renameSync(join(path, "docs"), join(path, "old"))
      mkdirSync(join(path, "docs"))
      writeFileSync(file, "one")
    } else {
      writeFileSync(file, "two")
      utimesSync(file, 0, 0)
    }
    return read.apply(this, args)
  })
  try {
    await expect(readArtifact(root, file)).rejects.toMatchObject({ statusCode: 404 })
    expect(spy).toHaveBeenCalled()
  } finally { spy.mockRestore() }
})

it.each([["a.md", 2], ["a.txt", 2], ["a.png", 10], ["a.csv", 25]] as const)(
  "accepts exactly the cap for %s and rejects another byte", async (name, mib) => {
    const size = mib * 1024 * 1024
    for (const length of [size, size + 1]) {
      const bytes = name === "a.png" ? chunk("paDd", Buffer.alloc(length - png.length - 12)) : Buffer.alloc(length, 65)
      writeFileSync(join(path, name), bytes)
      if (length === size) expect((await readArtifact(root, name)).bytes.length).toBe(size)
      else await expect(readArtifact(root, name)).rejects.toMatchObject({ statusCode: 413 })
    }
  })

it.each(["a.md", "a.txt", "a.csv", "a.html", "a.htm"])("validates UTF-8 and screens key headers in %s", async name => {
  for (const invalid of [Buffer.from([255]), "x\0y", "x\n-----BEGIN OPENSSH PRIVATE KEY-----", "-----BEGIN PRIVATE KEY-----"]) {
    writeFileSync(join(path, name), invalid)
    await expect(readArtifact(root, name)).rejects.toMatchObject({ statusCode: 415 })
  }
})

it("returns exact bytes and fixed media types", async () => {
  for (const [name, data, mime] of [
    ["a.JPG", await pixel.clone().jpeg().toBuffer(), "image/jpeg"], ["a.webp", await pixel.clone().webp().toBuffer(), "image/webp"],
    ["a.PDF", "%PDF-1.7\n%%EOF\n", "application/pdf"], ["a.zip", zip, "application/zip"],
    ["a.htm", "<script>1</script>", "text/html"], ["a.csv", "a,b", "text/csv"], ["a.txt", "ok", "text/plain"],
  ] as const) {
    writeFileSync(join(path, name), data)
    expect(await readArtifact(root, name)).toEqual({ name, mime, bytes: Buffer.from(data) })
  }
})

it("refuses spoofed or broken downloads, mismatched images and APNG", async () => {
  const missingDescriptor = Buffer.from(zip)
  missingDescriptor.writeUInt16LE(8, 6)
  missingDescriptor.writeUInt16LE(8, 32 + 8)
  const badZip = Buffer.from(zip)
  badZip.writeUInt32LE(99, 32 + 42)
  for (const [name, data] of [
    ["a.pdf", "<html>%%EOF"], ["a.pdf", "%PDF-1.7\ntruncated"], ["a.zip", zip.subarray(0, -1)], ["a.zip", badZip], ["a.zip", missingDescriptor],
    ["a.jpg", png], ["a.png", png.subarray(0, -1)], ["a.webp", "<svg/>"],
    ["a.png", chunk("acTL", Buffer.from("0000000200000000", "hex"))],
  ] as const) {
    writeFileSync(join(path, name), data)
    await expect(readArtifact(root, name)).rejects.toMatchObject({ statusCode: 415 })
  }
})

it.each([["a.pdf", "%PDF-1.7\njunk%%EOF"], ["a.png", Buffer.concat([png, png.subarray(-12)])]] as const)(
  "rejects a misplaced end marker in %s", async (name, data) => {
    writeFileSync(join(path, name), data)
    await expect(readArtifact(root, name)).rejects.toMatchObject({ statusCode: 415 })
  })

it("sanitizes the download name and accepts a ZIP with a data descriptor", async () => {
  writeFileSync(join(path, "a<b>.md"), "text")
  expect((await readArtifact(root, "a<b>.md")).name).toBe("a_b_.md")
  const local = Buffer.from(zip.subarray(0, 32))
  const central = Buffer.from(zip.subarray(32))
  local.writeUInt16LE(8, 6)
  local.fill(0, 14, 26)
  central.writeUInt16LE(8, 8)
  const descriptor = Buffer.concat([Buffer.from("504b0708", "hex"), central.subarray(16, 28)])
  central.writeUInt32LE(local.length + descriptor.length, central.length - 6)
  const data = Buffer.concat([local, descriptor, central])
  writeFileSync(join(path, "stream.zip"), data)
  expect((await readArtifact(root, "stream.zip")).bytes).toEqual(data)
})
