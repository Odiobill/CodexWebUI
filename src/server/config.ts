import { isIPv4, isIPv6, SocketAddress } from "node:net"
import { homedir } from "node:os"
import { join } from "node:path"

export interface Config {
  origin: string
  host: string
  port: number
  stateDir: string
  codexPath: string
}

function isPrivateHost(host: string): boolean {
  if (isIPv4(host)) {
    const [first, second] = host.split(".").map(Number)
    return first === 127 || first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
  }
  return isIPv6(host) && (host === "::1" || /^f[cd][0-9a-f]{2}:/i.test(host))
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const origin = URL.parse(env.ORIGIN ?? "")
  if (!origin || origin.protocol !== "https:" || origin.href !== origin.origin + "/") {
    throw new Error("ORIGIN must be an HTTPS origin")
  }

  const raw = env.HOST ?? "127.0.0.1"
  const host = isIPv6(raw) ? new SocketAddress({ family: "ipv6", address: raw }).address : raw
  if (!isPrivateHost(host)) throw new Error("HOST must be a private IP address")

  const port = Number(env.PORT ?? "8787")
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535")
  }

  return {
    origin: origin.origin,
    host,
    port,
    stateDir: env.STATE_DIR || join(homedir(), ".local/state/codex-web-ui"),
    codexPath: env.CODEX_PATH || "codex",
  }
}
