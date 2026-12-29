import { sampleResponse } from "./protocol.js"
import type { Rpc } from "./transport.js"

export function samplingAvailable(rpc: Rpc | null): boolean {
  return typeof rpc?.sample === "function"
}

export function cancelSample(rpc: Rpc, requestId: number) {
  return rpc.call("thread/sample/cancel", { requestId })
}

export function sampleText(result: unknown, expectedTurnId: string): string | null {
  const sample = sampleResponse.safeParse(result).data
  return sample?.sourceTurnId === expectedTurnId ? sample.text : null
}
