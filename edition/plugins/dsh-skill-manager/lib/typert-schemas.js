import { z } from 'zod'

const skillSummarySchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().min(1).max(1024),
  source: z.literal('personal'),
}).strict()

export const skillSummaryResult = Object.freeze({
  mode: 'strict', create() { return this.schema },
  typeSymbol: '@chatecnu-work/dsh-skill-manager-native#SkillSummary',
  schema: skillSummarySchema,
})

export const skillListResult = Object.freeze({
  mode: 'strict', create() { return this.schema },
  typeSymbol: '@chatecnu-work/dsh-skill-manager-native#SkillList',
  schema: z.object({ skills: z.array(skillSummarySchema) }).strict(),
})

export const skillCatalogResult = Object.freeze({
  mode: 'strict', create() { return this.schema },
  typeSymbol: '@chatecnu-work/dsh-skill-manager-native#SkillCatalog',
  schema: z.object({ skills: z.array(z.object({
    name: z.string().min(1).max(64), description: z.string().max(1024),
    source: z.enum(['builtin', 'personal']), removable: z.boolean(), available: z.boolean(),
    requirement: z.enum(['', 'accountUnavailable', 'signInRequired', 'serviceRequired', 'checkFailed']),
    displayName: z.string().max(128).optional(), displayDescription: z.string().max(1024).optional(),
    group: z.enum(['create', 'research', 'organize', 'assist']).optional(),
  }).strict()) }).strict(),
})

export function jsonParameter(name, schema, typeSymbol) {
  return Object.freeze({
    name, wire: name, source: 'json',
    codec: Object.freeze({ mode: 'strict', create() { return this.schema }, typeSymbol, schema }),
  })
}

export const createInputSchema = z.object({
  name: z.string().min(1).max(64),
  description: z.string().min(1).max(1024),
  instructions: z.string().min(1).max(262144),
}).strict()

export const sourcePathSchema = z.string().min(1).max(4096)
export const skillNameSchema = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
