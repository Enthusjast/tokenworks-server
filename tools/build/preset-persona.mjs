// Apply a school preset's `persona` override to the plugin rows copied from its
// base preset. The official preset template carries one `persona` row
// (`@deepseek-ai/dsh-persona`); `prefix`/`suffix` there are the only per-preset
// system-prompt text that stays inside that preset's scope.
//
// `persona.suffix` renders as `deployment:persona-suffix` (order 10200), after
// the first-party and tool guidance. Omitted means the base row is left as is.

/**
 * @param {readonly {id?: string, config?: Record<string, unknown>}[]} plugins
 *   Plugin rows copied from the base preset.
 * @param {{prefix?: string, suffix?: string, complete?: boolean, includeRuntimeContext?: boolean}} [persona]
 *   Optional persona override declared on the preset row.
 * @returns Plugin rows with the persona row merged, or the input unchanged.
 */
export function applyPresetPersona(plugins, persona) {
  if (!persona) return plugins
  if (!plugins.some(row => row.id === 'persona')) throw Error('preset persona override needs a copied persona row')
  return plugins.map(row => row.id === 'persona'
    ? { ...row, config: { ...row.config, ...persona } }
    : row)
}
