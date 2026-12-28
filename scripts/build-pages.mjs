import { copyFile, mkdir, rm } from "node:fs/promises"
import { basename, join } from "node:path"

const output = "dist/pages"
const files = [
  "landing/index.html",
  "landing/site.css",
  "landing/site.js",
  "src/web/sounds/boop.wav",
  "landing/landscape.svg",
  "landing/waves.svg",
  "public/icon-192.png",
  "docs/assets/workspace.png",
]

await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
for (const file of files) {
  await copyFile(join(import.meta.dirname, "..", file), join(output, basename(file)))
}
