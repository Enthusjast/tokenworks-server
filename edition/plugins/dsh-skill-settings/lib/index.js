import z from '@deepseek-ai/schemastery'

export const name = 'skill-settings-native'
export const SETTINGS_NAMESPACE = 'chatecnu-skills'
const names = () => z.array(z.string().pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).default([])
export const SettingsSchema = z.object({ disabled: names(), enabled: names(), defaultDisabled: names() })
export const Config = z.object({ disabled: names().volatile(), enabled: names().volatile(), defaultDisabled: names().volatile() })

// The official Loader owns the durable Host form; providers read this one entry.
export function apply() {}
