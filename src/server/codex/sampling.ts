import { sampleResponse } from "./protocol.js"
import type { Rpc } from "./transport.js"

export function samplingAvailable(rpc: Rpc | null): boolean {
  return typeof rpc?.sample === "function"
}

// No CLI/provider/configuration has verified entitlement, schema, cancellation,
// inherited context, history, approvals, hooks and exclusion of all actions
// (including hosted tools and MCP). Only synthetic tests replace this gate.
export function verifiedSampling(): boolean {
  return false
}

export function cancelSample(rpc: Rpc, requestId: number) {
  return rpc.call("thread/sample/cancel", { requestId })
}

export function sampleText(result: unknown, expectedTurnId: string): string | null {
  const sample = sampleResponse.safeParse(result).data
  return sample?.sourceTurnId === expectedTurnId ? sample.text : null
}
