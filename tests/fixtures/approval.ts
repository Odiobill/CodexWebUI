export const pwdScope = {
  kind: "command", itemId: "item", startedAtMs: 1, environmentId: null,
  command: "pwd", cwd: "/work", reason: "Show the test directory?",
  commandActions: [{ type: "unknown", command: "pwd" }],
  proposedExecpolicyAmendment: ["pwd"],
  availableDecisions: [
    "accept",
    { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"] } },
    "cancel",
  ],
}

const host = "packages.example.test"
export const networkScope = {
  kind: "command", itemId: "item", startedAtMs: 1, environmentId: null,
  networkApprovalContext: { host, protocol: "https" },
  proposedNetworkPolicyAmendments: [{ host, action: "allow" }, { host, action: "deny" }],
  availableDecisions: [
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "deny" } } },
    { applyNetworkPolicyAmendment: { network_policy_amendment: { host, action: "allow" } } },
  ],
}

export const sessionScope = {
  ...pwdScope, proposedExecpolicyAmendment: undefined,
  availableDecisions: ["decline", "acceptForSession", "accept"],
}
