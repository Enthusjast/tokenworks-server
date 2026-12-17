import { accountBindingAvailable } from '@chatecnu-work/dsh-skill-control-native/core'

// Report the same authorization prerequisites used by the skill provider.
// An organization-bound skill must never fall back to a personal API key.
export async function skillReadiness(ctx, { binding, credential, capability }) {
  const unavailable = requirement => ({ available: false, requirement })
  try {
    if (binding) {
      const accounts = ctx.get('oidcAccounts')
      if (!accounts) return unavailable('accountUnavailable')
      if (!await accountBindingAvailable(accounts, binding))
        return unavailable('signInRequired')
    } else if (credential && !(await ctx.credentials.describe(credential))?.configured) {
      return unavailable('serviceRequired')
    }
    if (capability) {
      const services = ctx.get('artifactServices')
      const providers = capability === 'image-generation' ? await services?.images?.list() : []
      if (!providers?.some(row => row.available === true)) return unavailable('serviceRequired')
    }
    return { available: true, requirement: '' }
  } catch {
    return unavailable('checkFailed')
  }
}
