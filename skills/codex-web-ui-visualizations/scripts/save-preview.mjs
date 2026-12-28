import { constants as fs } from "node:fs"
import { mkdir, open, lstat } from "node:fs/promises"
import { createHash, randomUUID } from "node:crypto"

const handles = []
const limit = 5 * 1024 * 1024
function requireSafe(value) {
  if (!value) throw new Error()
}
async function pin(path, flags, mode) {
  const handle = await open(path, flags | fs.O_NOFOLLOW, mode)
  handles.push({ path, handle })
  return handle
}
const child = (parent, name) => "/proc/self/fd/" + parent.fd + "/" + name

async function verify(output, size) {
  for (const { path, handle } of handles.toReversed()) {
    const entry = await lstat(path, { bigint: true })
    const actual = await handle.stat({ bigint: true })
    requireSafe(entry.ino === actual.ino && entry.dev === actual.dev)
    if (handle === output) requireSafe(actual.isFile() && actual.nlink === 1n && actual.size === BigInt(size))
  }
}

async function save() {
  const thread = process.env.CODEX_THREAD_ID
  const title = process.argv[2]
  requireSafe(process.platform === "linux" && process.argv.length === 3 && thread &&
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(thread))
  requireSafe(title?.trim() && Array.from(title).length <= 120 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(title))
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    requireSafe(size <= limit)
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  requireSafe(new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim())
  const file = "preview-" + randomUUID() + ".html"
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const line = "[[codex-web-ui-preview:" + JSON.stringify({ v: 1, file, sha256, title }) + "]]"
  requireSafe(Buffer.byteLength(line) <= 1024)

  const flags = fs.O_RDONLY | fs.O_DIRECTORY
  const cwd = process.cwd()
  let dir = await pin(".", flags)
  handles[0].path = cwd
  for (const name of [".local", "visualizations", thread]) {
    const path = child(dir, name)
    try { await mkdir(path, { mode: 0o700 }) }
    catch (error) { if (error.code !== "EEXIST") throw error }
    dir = await pin(path, flags)
  }
  await verify()
  const output = await pin(child(dir, file), fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL, 0o600)
  await verify(output, 0)
  await output.writeFile(bytes)
  await output.sync()
  await verify(output, size)
  return line
}
try {
  const line = await save()
  await Promise.all(handles.map(({ handle }) => handle.close()))
  console.log(line)
} catch {
  await Promise.allSettled(handles.map(({ handle }) => handle.close()))
  console.error("Could not save this preview. Check the thread, directory, title and UTF-8 input.")
  process.exitCode = 1
}
