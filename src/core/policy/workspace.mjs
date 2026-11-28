// Callers supply the current trusted server state and a grant resolved by OAuth.
// This decision governs workspace access only. File operations must also enforce path policy.
const modeCapabilities = Object.freeze({
  review: Object.freeze(['read']),
  edit: Object.freeze(['read', 'write']),
  run: Object.freeze(['read', 'write']),
})

export function workspaceDenial({ grant, state, workspaceId, capability, now }) {
  if (!grant) return 'AUTH_REQUIRED'
  if (grant.revoked || !Number.isFinite(grant.expiresAt) ||
      !Number.isFinite(now) || now >= grant.expiresAt) return 'REVOKED'
  if (state.remoteEnabled !== true) return 'REMOTE_PAUSED'
  if (!state.workspaceId || workspaceId !== state.workspaceId ||
      workspaceId !== grant.workspaceId) return 'WORKSPACE_NOT_APPROVED'
  if (!Object.hasOwn(modeCapabilities, state.mode) ||
      !modeCapabilities[state.mode].includes(capability) ||
      !Array.isArray(grant.capabilities) ||
      !grant.capabilities.includes(capability)) return 'POLICY_DENIED'
  return null
}
