import { z } from "zod"
import { targetSchema } from "./api.js"
import type { CommandProblem } from "./command-approval.js"

export type NoticeReason = CommandProblem | "invalidContext" | "ambiguousId" | "trackingFull" |
  "unsupportedRequest" | "unassigned" | "uncertain" | "overflow"

const explanations = {
  missingChoices: "Codex didn’t specify which decisions are available.",
  invalidChoices: "Codex offered unsupported or conflicting decisions.",
  unsupportedScope: "The web UI can’t show the full scope of this request.",
  terminalInput: "The web UI can’t verify the terminal input and its destination.",
  humanCheckpoint: "This human approval checkpoint isn’t supported in the web UI.",
  invalidContext: "The web UI couldn’t match this request to an active turn.",
  ambiguousId: "Codex reused a request identifier before the earlier request was resolved.",
  trackingFull: "The web UI reached its limit for tracking unresolved approvals.",
  unsupportedRequest: "This request is unsupported in the web UI. No permission was granted.",
  unassigned: "The web UI couldn’t match an approval request to a conversation. Check CLI compatibility before trying again.",
  uncertain: "Delivery is uncertain. Check the conversation before taking further action.",
  overflow: "earlier warnings were combined. Individual details are no longer available.",
} satisfies Record<NoticeReason, string>

export const dismissSchema = z.strictObject({ id: z.uuid(), target: targetSchema.nullable() })
export const noticeSchema = dismissSchema.extend({
  turnId: z.string().min(1).nullable(),
  reason: z.enum(Object.keys(explanations) as NoticeReason[]),
  count: z.int().positive(),
  dismissed: z.boolean(),
})
export type Notice = z.infer<typeof noticeSchema>

export function noticeText(n: Notice): string {
  const explanation = explanations[n.reason]
  switch (n.reason) {
    case "overflow": return n.count + " " + explanation
    case "unassigned":
    case "unsupportedRequest":
    case "uncertain": return explanation
    case "invalidContext":
    case "ambiguousId":
    case "trackingFull": return explanation + " The web UI rejected the request. No permission was granted."
    default: return explanation + " The web UI rejected the request. No permission was granted. Check CLI compatibility before trying again."
  }
}

export function appendNotice(rows: Notice[], incoming: Notice, summaryId: string): Notice[] {
  if (rows.length < 64) return [...rows, incoming]
  const dismissed = rows.findIndex(n => n.dismissed)
  if (dismissed >= 0) return [...rows.toSpliced(dismissed, 1), incoming]
  // Changing the membership invalidates any in-flight dismissal of the old count.
  const count = rows[0].count + rows[1].count
  return [{ id: summaryId, target: null, turnId: null, reason: "overflow", count, dismissed: false },
    ...rows.slice(2), incoming]
}
