// Manual stdio probe. No network, file writes or external action.
import { createInterface } from "node:readline"

const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
const pending = new Map()
let sequence = 0

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (id === undefined) continue
  const respond = result => send({ id, result })
  if (method === "initialize") {
    respond({
      protocolVersion: params.protocolVersion,
      serverInfo: { name: "local-consent", version: "1.0.0" },
      capabilities: { tools: {} },
    })
  } else if (method === "ping") {
    respond({})
  } else if (method === "tools/list") {
    respond({ tools: [{
      name: "decide", description: "Ask for consent and report the decision without taking any action.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    }] })
  } else if (method === "tools/call" && params.name === "decide") {
    const requestId = ++sequence
    pending.set(requestId, id)
    send({ id: requestId, method: "elicitation/create", params: {
      mode: "form", message: "Allow the local test action?",
      requestedSchema: {
        type: "object", required: ["consent"],
        properties: { consent: { type: "boolean", title: "Consent", default: false } },
      },
    } })
  } else if (!method && pending.has(id)) {
    const consent = result?.action === "accept" && result.content?.consent === true
    const text = JSON.stringify({ action: result?.action ?? "error", consent })
    send({ id: pending.get(id), result: { content: [{ type: "text", text }] } })
    pending.delete(id)
  } else if (method) {
    send({ id, error: { code: -32601, message: "Unknown method or tool" } })
  }
}
