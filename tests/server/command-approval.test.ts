import { expect, it } from "vitest"
import { parseCommand } from "../../src/server/codex/command-approval.js"
import { decode } from "../../src/server/codex/protocol.js"
import { commandSelectionSchema, commandViewSchema, type CommandProblem } from "../../src/shared/command-approval.js"
import { networkScope, pwdScope } from "../fixtures/approval.js"

const host = "packages.example.test"
const exec = (...args: string[]) => ({ acceptWithExecpolicyAmendment: { execpolicy_amendment: args } })
const network = (host: string) => ({ applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "deny" } } })

it("preserves the three 0.172.0 choices in order", () => {
  const parsed = parseCommand(pwdScope)
  expect(parsed).toMatchObject({ ok: true, choices: pwdScope.availableDecisions,
    view: { options: [{ kind: "accept" }, { kind: "exec", prefix: ["pwd"] }, { kind: "cancel" }] } })
})

it("keeps callback metadata and excludes trace, proposals and parsed action details", () => {
  const frame = decode(Buffer.from(JSON.stringify({
    id: 1, method: "item/commandExecution/requestApproval", trace: { private: "trace" },
    params: { threadId: "thread", turnId: "turn", ...pwdScope, approvalId: "callback",
      commandActions: [{ type: "read", command: "cat file", name: "private", path: "/work/file" }] },
  })))
  if (!("params" in frame)) throw new Error("Missing params")
  const { threadId, turnId, ...scope } = frame.params as Record<string, unknown>
  const parsed = parseCommand(scope)
  if (!parsed.ok) throw new Error(parsed.reason)
  expect(commandViewSchema.parse(parsed.view)).toEqual({
    scope: { kind: "command", itemId: "item", startedAtMs: 1, environmentId: null, approvalId: "callback",
      command: "pwd", cwd: "/work", reason: "Show the test directory?" },
    options: [{ kind: "accept" }, { kind: "exec", prefix: ["pwd"] }, { kind: "cancel" }],
  })
})

it.each([undefined, null, [], ["accept", "future"], [{ accept: true }]].map(value => ({ value })))(
  "rejects the entire invalid list %j", ({ value: availableDecisions }) => {
    expect(parseCommand({ ...pwdScope, availableDecisions }).ok).toBe(false)
  })

it("keeps exact rule positions and permission restrictions", () => {
  const profile = {
    network: { enabled: false },
    fileSystem: {
      read: ["/work"], write: ["/work/output"], globScanMaxDepth: 3,
      entries: [
        { access: "deny", path: { type: "glob_pattern", pattern: "**/.env" } },
        { access: "read", path: { type: "special", value: { kind: "project_roots", subpath: "src" } } },
        { access: "write", path: { type: "path", path: "/work/output" } },
      ],
    },
  }
  const parsed = parseCommand({ ...networkScope, additionalPermissions: profile })
  if (!parsed.ok) throw new Error(parsed.reason)
  expect(parsed.view.options.map(o => o.kind)).toEqual(["network","network"])
  expect(parsed.view.options).toEqual([{ kind: "network", host, action: "deny" }, { kind: "network", host, action: "allow" }])
  expect(parsed.choices).toEqual([
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "deny" } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "allow" } } },
  ])
  expect(parsed.view.scope.additionalPermissions).toEqual(profile)
})

it("defaults omitted kind and preserves distinct prefixes, repeated kinds and empty arguments without proposals", () => {
  const { kind, proposedExecpolicyAmendment, ...scope } = pwdScope
  const parsed = parseCommand({ ...scope, availableDecisions: [exec("pwd"), exec("pwd", ""), "cancel", "cancel"] })
  expect(parsed).toMatchObject({ ok: true, view: { scope: { kind: "command" }, options: [
    { kind: "exec", prefix: ["pwd"] }, { kind: "exec", prefix: ["pwd", ""] }, { kind: "cancel" }, { kind: "cancel" },
  ] } })
})

it("keeps all four simple choices and ignores unused proposals", () => {
  const parsed = parseCommand({ ...pwdScope, availableDecisions: ["decline", "acceptForSession", "cancel", "accept"] })
  expect(parsed).toMatchObject({ ok: true, view: { options: [
    { kind: "decline" }, { kind: "acceptForSession" }, { kind: "cancel" }, { kind: "accept" },
  ] } })
})

it("accepts a self-contained managed network rule with a shell preview", () => {
  const { proposedNetworkPolicyAmendments, ...scope } = networkScope
  expect(parseCommand({ ...scope, command: "fetch", availableDecisions: [network(host)] }))
    .toMatchObject({ ok: true, view: { options: [{ kind: "network", host, action: "deny" }] } })
})

it("preserves explicit nulls and accepts the other parsed action variants", () => {
  const parsed = parseCommand({
    ...networkScope, command: null, reason: null, approvalId: null, cwd: null, additionalPermissions: null,
    commandActions: [{ type: "search", command: "rg", query: null, path: null }, { type: "listFiles", command: "ls" }],
  })
  expect(parsed).toMatchObject({ ok: true, view: { scope: {
    command: null, reason: null, approvalId: null, cwd: null, additionalPermissions: null,
  } } })
})

const { availableDecisions, ...scopeWithoutChoices } = pwdScope
const invalid: [string, unknown, CommandProblem][] = [
  ["missing property", scopeWithoutChoices, "missingChoices"],
  ["undefined", { ...pwdScope, availableDecisions: undefined }, "missingChoices"],
  ["null", { ...pwdScope, availableDecisions: null }, "missingChoices"],
  ["empty", { ...pwdScope, availableDecisions: [] }, "missingChoices"],
  ["non-array", { ...pwdScope, availableDecisions: "accept" }, "invalidChoices"],
  ["null element", { ...pwdScope, availableDecisions: ["accept", null] }, "invalidChoices"],
  ["malformed argument", { ...pwdScope, availableDecisions: [
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd", 1] } },
  ] }, "invalidChoices"],
  ["network rule extra key", { ...networkScope, availableDecisions: [
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "allow", port: 443 } } },
  ] }, "invalidChoices"],
  ["unknown network action", { ...networkScope, availableDecisions: [
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "future" } } },
  ] }, "invalidChoices"],
  ["nested key", { ...pwdScope, availableDecisions: [
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"], extra: true } },
  ] }, "invalidChoices"],
  ["empty executable", { ...pwdScope, availableDecisions: [exec("")] }, "invalidChoices"],
  ["blank executable", { ...pwdScope, availableDecisions: [exec(" ")] }, "invalidChoices"],
  ["empty prefix", { ...pwdScope, availableDecisions: [exec()] }, "invalidChoices"],
  ["different prefix", { ...pwdScope, availableDecisions: [exec("pwd", "--")] }, "invalidChoices"],
  ["different action", { ...networkScope, proposedNetworkPolicyAmendments: [{ host, action: "allow" }] }, "invalidChoices"],
  ["mixed rules", { ...pwdScope, availableDecisions: [exec("pwd"), network(host)] }, "invalidChoices"],
  ["network without context", { ...pwdScope, availableDecisions: [network(host)] }, "invalidChoices"],
  ["exec on network", { ...networkScope, command: "pwd", availableDecisions: [exec("pwd")] }, "invalidChoices"],
  ["wrong host", { ...networkScope, availableDecisions: [network(host.toUpperCase())] }, "invalidChoices"],
  ["blank host", { ...networkScope, availableDecisions: [network(" ")] }, "invalidChoices"],
  ["missing host", { ...networkScope, networkApprovalContext: { protocol: "https" } }, "unsupportedScope"],
  ["unknown protocol", { ...networkScope, networkApprovalContext: { host, protocol: "ftp" } }, "unsupportedScope"],
  ["unknown root", { ...pwdScope, additionalPermissions: { fileSystem: { entries: [
    { access: "write", path: { type: "special", value: { kind: "unknown", path: "future" } } },
  ] } } }, "unsupportedScope"],
  ["unknown action", { ...pwdScope, commandActions: [{ type: "future", command: "pwd" }] }, "unsupportedScope"],
  ["extra action key", { ...pwdScope, commandActions: [{ type: "unknown", command: "pwd", private: true }] }, "unsupportedScope"],
  ["extra scope key", { ...pwdScope, private: true }, "unsupportedScope"],
  ["missing command", { ...pwdScope, command: null }, "unsupportedScope"],
  ["blank command", { ...pwdScope, command: " " }, "unsupportedScope"],
  ["terminal input", { ...pwdScope, kind: "writeStdin" }, "terminalInput"],
  ["checkpoint", { ...pwdScope, kind: "humanCommand" }, "humanCheckpoint"],
]
it.each(invalid)("rejects %s", (_, scope, reason) => {
  const result = parseCommand(scope)
  expect(result).toMatchObject({ ok: false, reason })
})

it("accepts only safe positions and explicit true confirmation", () => {
  const selection = { action: "command", index: 0 }
  expect(commandSelectionSchema.parse(selection)).toEqual(selection)
  expect(commandSelectionSchema.parse({ ...selection, confirmed: true })).toEqual({ ...selection, confirmed: true })
  for (const invalid of [{ index: -1 }, { index: 0.5 }, { index: Number.MAX_SAFE_INTEGER + 1 },
    { confirmed: false }, { confirmed: null }, { scope: {} }]) {
    expect(commandSelectionSchema.safeParse({ ...selection, ...invalid }).success).toBe(false)
  }
})
