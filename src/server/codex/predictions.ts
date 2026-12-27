import type { FastifyInstance } from "fastify"
import { z } from "zod"
import type { Target } from "../../shared/api.js"
import type { Rpc } from "./transport.js"

const updated = z.object({
  threadId: z.string(), sourceTurnId: z.string(),
  result: z.object({ type: z.enum(["completed", "failed"]), text: z.string().nullish() }),
})

type Pending = { target: Target; sourceTurnId: string; rpc: Rpc; timer: NodeJS.Timeout }

// No production opt-in until native prediction support is verified with the account.
export function createPredictions(app: FastifyInstance, verified = false) {
  const requests = new Map<string, Pending>()
  function cancel(threadId: string) {
    clearTimeout(requests.get(threadId)?.timer)
    requests.delete(threadId)
  }

  if (verified) app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") {
      for (const [id, request] of requests) if (request.rpc === rpc) cancel(id)
      return
    }
    if (frame.kind !== "notification" || frame.method !== "thread/prediction/updated") return
    const event = updated.safeParse(frame.params).data
    if (!event) return
    const { threadId, sourceTurnId, result } = event
    const request = requests.get(threadId)
    if (!request || request.rpc !== rpc || app.runtime.current !== rpc || request.sourceTurnId !== sourceTurnId) return
    cancel(threadId)
    if (result.type === "completed" && result.text?.trim()) {
      app.live.publish({ type: "prediction", target: request.target, sourceTurnId, text: result.text })
    }
  })

  async function predict(target: Target, sourceTurnId: string): Promise<void> {
    const rpc = app.runtime.current
    if (!verified || !rpc) return
    const { threadId } = target
    cancel(threadId)
    const timer = setTimeout(() => cancel(threadId), 30000).unref()
    const request = { rpc, target, sourceTurnId, timer }
    requests.set(threadId, request)
    try {
      await rpc.call("thread/prediction/request", { threadId, sourceTurnId })
    } catch {
      if (requests.get(threadId) === request) cancel(threadId)
    }
  }
  return { predict, cancel }
}
