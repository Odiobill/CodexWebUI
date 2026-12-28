import { readFileSync } from "node:fs"
import { z } from "zod"

const manifest = new URL("../../package.json", import.meta.url)
export const webVersion = z.string().min(1).parse(JSON.parse(readFileSync(manifest, "utf8")).version)

export function parseCliVersion(agent: string) {
  // The target CLI prefixes its version with the name supplied during initialization.
  if (agent.indexOf("codex_web_ui/", 1) !== -1) return null
  return /^codex_web_ui\/(\d{1,6}\.\d{1,6}\.\d{1,6})(?:\s|$)/.exec(agent)?.[1] ?? null
}
