import { requiredAccountBinding, requiredCredential, requiredCapability } from '@chatecnu-work/dsh-skill-control-native/core'
import { skillDisplayMetadata } from './skill-display.js'
import { skillReadiness } from './skill-readiness.js'

// Management includes disabled and unready bundled skills; discovery applies policy separately.
export async function readSkillCatalog(ctx, provider, store, signal) {
  const observation = await provider.list({ signal })
  if (!Array.isArray(observation)) throw new Error('Bundled skill catalog could not be read completely')
  const personal = await store.listDefinitions()
  const candidates = [...observation.map(candidate => ({ ...candidate, source: 'builtin' })), ...personal.map(candidate => ({ ...candidate, source: 'personal' }))]
  const skills = await Promise.all(candidates.map(async candidate => ({
    name: candidate.name, description: candidate.description, source: candidate.source, removable: candidate.source === 'personal',
    ...skillDisplayMetadata(candidate),
    ...await skillReadiness(ctx, {
      binding: requiredAccountBinding(candidate), credential: requiredCredential(candidate), capability: requiredCapability(candidate),
    }),
  })))
  signal.throwIfAborted()
  return { skills }
}
