import { z } from "zod"
import {
  commandScopeSchema, networkRuleSchema, prefixSchema, simpleCommandSchema,
  type CommandProblem, type CommandView,
} from "../../shared/command-approval.js"

const command = z.string()
const commandAction = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("read"), command, name: z.string(), path: z.string() }),
  z.strictObject({ type: z.literal("listFiles"), command, path: z.string().nullish() }),
  z.strictObject({ type: z.literal("search"), command, query: z.string().nullish(), path: z.string().nullish() }),
  z.strictObject({ type: z.literal("unknown"), command }),
])
const nativeScope = commandScopeSchema.extend({
  kind: z.literal("command").default("command"),
  commandActions: z.array(commandAction).nullish(),
  proposedExecpolicyAmendment: prefixSchema.nullish(),
  proposedNetworkPolicyAmendments: z.array(networkRuleSchema).nullish(),
  availableDecisions: z.unknown().optional(),
})
const nativeChoice = z.union([
  simpleCommandSchema,
  z.strictObject({ acceptWithExecpolicyAmendment: z.strictObject({ execpolicy_amendment: prefixSchema }) }),
  z.strictObject({ applyNetworkPolicyAmendment: z.strictObject({ network_policy_amendment: networkRuleSchema }) }),
])
const choicesSchema = z.array(nativeChoice).min(1)
type NativeChoice = z.infer<typeof nativeChoice>
export type ParsedCommand =
  | { ok: true, view: CommandView, choices: readonly NativeChoice[] }
  | { ok: false, reason: CommandProblem }

function matchesScope(choice: NativeChoice, scope: z.infer<typeof nativeScope>) {
  if (typeof choice === "string") return true
  if ("acceptWithExecpolicyAmendment" in choice) {
    const prefix = choice.acceptWithExecpolicyAmendment.execpolicy_amendment
    const proposal = scope.proposedExecpolicyAmendment
    return scope.networkApprovalContext == null &&
      (proposal == null || (proposal.length === prefix.length && proposal.every((arg, i) => arg === prefix[i])))
  }
  const { host, action } = choice.applyNetworkPolicyAmendment.network_policy_amendment
  return host === scope.networkApprovalContext?.host &&
    (scope.proposedNetworkPolicyAmendments?.some(rule => rule.host === host && rule.action === action) ?? true)
}

function displayOption(choice: NativeChoice): CommandView["options"][number] {
  if (typeof choice === "string") return { kind: choice }
  if ("acceptWithExecpolicyAmendment" in choice) {
    return { kind: "exec", prefix: choice.acceptWithExecpolicyAmendment.execpolicy_amendment }
  }
  return { kind: "network", ...choice.applyNetworkPolicyAmendment.network_policy_amendment }
}

export function parseCommand(scope: unknown): ParsedCommand {
  if (scope && typeof scope === "object" && "kind" in scope) {
    if (scope.kind === "writeStdin") return { ok: false, reason: "terminalInput" }
    if (scope.kind === "humanCommand") return { ok: false, reason: "humanCheckpoint" }
  }
  const parsed = nativeScope.safeParse(scope)
  if (!parsed.success) return { ok: false, reason: "unsupportedScope" }
  const {
    availableDecisions, commandActions, proposedExecpolicyAmendment, proposedNetworkPolicyAmendments, ...display
  } = parsed.data
  if (!display.networkApprovalContext && !display.command?.trim()) return { ok: false, reason: "unsupportedScope" }
  if (availableDecisions == null || (Array.isArray(availableDecisions) && !availableDecisions.length)) {
    return { ok: false, reason: "missingChoices" }
  }
  const choices = choicesSchema.safeParse(availableDecisions)
  if (!choices.success || !choices.data.every(choice => matchesScope(choice, parsed.data))) {
    return { ok: false, reason: "invalidChoices" }
  }
  return { ok: true, choices: choices.data, view: { scope: display, options: choices.data.map(displayOption) } }
}
