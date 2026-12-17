// Styles for the character picker dialog. Colors, radii and shadows come from the official
// --dsw-* tokens so light, dark and the accent palettes follow the application theme.
export default `
.eduwork-pet-picker {
  --pet-text: var(--dsw-alias-label-primary);
  --pet-muted: var(--dsw-alias-label-secondary);
  --pet-bg: var(--dsw-alias-bg-layer-2);
  --pet-border: var(--dsw-alias-border-l2);
  --pet-accent: var(--dsw-alias-state-business-primary);
  --pet-tint: color-mix(in srgb, var(--pet-accent) 9%, var(--pet-bg));
  --pet-stage: color-mix(in srgb, var(--pet-text) 4%, var(--pet-bg));
  box-sizing: border-box;
  position: fixed;
  inset: 0;
  margin: auto;
  padding: 0;
  width: min(48rem, calc(100vw - 2rem));
  max-width: none;
  max-height: none;
  overflow: hidden;
  border: .5px solid var(--pet-border);
  border-radius: var(--dsw-radius-panel);
  background: var(--pet-bg);
  color: var(--pet-text);
  box-shadow: var(--dsw-elevation-prominent);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
}

.eduwork-pet-picker::backdrop { background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }
.eduwork-pet-picker h2, .eduwork-pet-picker h3, .eduwork-pet-picker p { margin: 0; }
.eduwork-pet-picker h2 { font-size: 16px; line-height: 24px; font-weight: 500; }
.eduwork-pet-picker h3 { font-size: 14px; line-height: 22px; font-weight: 500; overflow-wrap: anywhere; }

.eduwork-pet-picker button {
  border: 0;
  box-shadow: inset 0 0 0 .5px var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--pet-text);
  cursor: pointer;
  padding: 0 10px;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  min-height: 28px;
  text-align: center;
}

.eduwork-pet-picker button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.eduwork-pet-picker button[aria-pressed="true"] {
  background: var(--pet-tint);
  box-shadow: inset 0 0 0 1.5px var(--pet-accent);
}
.eduwork-pet-picker button:disabled { opacity: .4; cursor: default; }
.eduwork-pet-picker :is(button, summary):focus-visible { outline: 2px solid var(--pet-accent); outline-offset: 2px; }
.eduwork-pet-picker :is(h2, h3):focus { outline: none; }

.eduwork-pet-picker .pet-dialog-layout {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: min(38rem, calc(100dvh - 2rem));
}
.eduwork-pet-picker :is(.pet-dialog-header, .pet-dialog-footer) {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
}
.eduwork-pet-picker .pet-dialog-header { justify-content: space-between; border-bottom: .5px solid var(--pet-border); }
.eduwork-pet-picker button.pet-close { box-shadow: none; width: 28px; padding: 0; font-size: 18px; line-height: 1; color: var(--pet-muted); }

.eduwork-pet-picker .pet-dialog-body {
  display: grid;
  grid-template-columns: minmax(0, 13.5rem) minmax(0, 1fr);
  min-height: 0;
}
.eduwork-pet-picker :is(.pet-skin-list, .pet-detail) { min-width: 0; overflow: auto; overscroll-behavior: contain; }
.eduwork-pet-picker .pet-skin-list { padding: 12px; border-inline-end: .5px solid var(--pet-border); }
.eduwork-pet-picker .pet-skin-list button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  margin-bottom: 6px;
  padding: 6px 8px;
  min-height: 3.6rem;
  border-radius: var(--dsw-radius-md);
  font-size: 13px;
  line-height: 20px;
  text-align: start;
  overflow-wrap: anywhere;
}
.eduwork-pet-picker .pet-skin-list strong { font-weight: 500; }
.eduwork-pet-picker .pet-skin-list small { display: block; color: var(--pet-muted); font-size: 12px; line-height: 18px; }
.eduwork-pet-picker .pet-thumbnail { flex: 0 0 3rem; display: grid; place-items: center; }
.eduwork-pet-picker .pet-detail { padding: 14px 16px 16px; }
.eduwork-pet-picker .pet-back { margin-bottom: 10px; }
.eduwork-pet-picker .pet-preview-label, .eduwork-pet-picker .pet-attribution { color: var(--pet-muted); font-size: 12px; line-height: 18px; }
.eduwork-pet-picker .pet-attribution { display: flex; flex-wrap: wrap; gap: 2px 10px; overflow-wrap: anywhere; margin-top: 2px; }

.eduwork-pet-picker .pet-stage {
  position: relative;
  display: grid;
  place-items: center;
  min-height: 8rem;
  height: clamp(8rem, 29dvh, 13.625rem);
  border-radius: var(--dsw-radius-md);
  background: var(--pet-stage);
  margin-top: 10px;
  overflow: hidden;
}
.eduwork-pet-picker .pet-stage canvas { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
.eduwork-pet-picker .pet-state-mark {
  position: absolute;
  transform: translate(-50%, -50%);
  display: grid;
  place-items: center;
  width: 1.3rem;
  height: 1.3rem;
  border-radius: 50%;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-layer-1);
  font-weight: 500;
}
.eduwork-pet-picker .pet-preview-status {
  display: flex;
  justify-content: center;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 2rem;
  margin-top: 6px;
  color: var(--pet-muted);
}
.eduwork-pet-picker button.pet-play-toggle {
  position: absolute;
  inset-block-start: 8px;
  inset-inline-end: 8px;
  display: grid;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  padding: 0;
  border-radius: 50%;
  background: var(--pet-bg);
}
.eduwork-pet-picker button.pet-play-toggle::before {
  content: '';
  width: .9rem;
  height: .9rem;
  background: currentColor;
  clip-path: polygon(16% 0, 94% 50%, 16% 100%);
}
.eduwork-pet-picker button.pet-play-toggle[data-playing="true"] {
  background: var(--pet-tint);
  box-shadow: inset 0 0 0 1px var(--pet-accent);
}
.eduwork-pet-picker button.pet-play-toggle[data-playing="true"]::before {
  background: linear-gradient(to right, transparent 12%, currentColor 12% 39%, transparent 39% 61%, currentColor 61% 88%, transparent 88%);
  clip-path: none;
}
.eduwork-pet-picker button.pet-play-toggle:active { transform: translateY(1px) scale(.96); }
.eduwork-pet-picker .pet-actions {
  display: flex;
  align-items: center;
  justify-content: safe center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: thin;
  overscroll-behavior-inline: contain;
  margin-top: 10px;
  padding: 3px;
}
.eduwork-pet-picker .pet-actions button {
  flex: 0 0 auto;
  white-space: nowrap;
}
.eduwork-pet-picker details { margin-top: 10px; }
.eduwork-pet-picker summary { cursor: pointer; width: fit-content; margin: 0 auto 6px; color: var(--pet-muted); font-size: 12px; }
.eduwork-pet-picker details .pet-actions { margin-top: 0; }
.eduwork-pet-picker .pet-dialog-footer { flex-wrap: wrap; justify-content: flex-end; border-top: .5px solid var(--pet-border); }
.eduwork-pet-picker .pet-dialog-footer p { flex: 1 0 100%; font-size: 12px; line-height: 18px; }
.eduwork-pet-picker [role="alert"] { color: var(--dsw-alias-state-error-primary); }
.eduwork-pet-picker .pet-dialog-footer button { min-height: 36px; padding: 0 16px; border-radius: var(--dsw-radius-md); font-size: 14px; line-height: 22px; }
.eduwork-pet-picker button.pet-confirm:not(:disabled) {
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.eduwork-pet-picker button.pet-confirm:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }

.eduwork-pet-picker[data-compact="true"] .pet-dialog-body { grid-template-columns: minmax(0, 1fr); }
.eduwork-pet-picker[data-compact="true"] .pet-skin-list { border-inline-end: 0; }
.eduwork-pet-picker[data-compact="true"] .pet-stage { height: clamp(8rem, 25dvh, 12rem); }
`
