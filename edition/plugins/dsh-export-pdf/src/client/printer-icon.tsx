/**
 * The composer menu row's glyph: a printer with a sheet resting in the feed
 * tray, an output sheet at the mouth, and the panel indicator on the right.
 *
 * Drawn in the shared icon language rather than borrowed from it: the product
 * set has no printer, and a shared glyph may only live in
 * `@deepseek-ai/dsh-client-ui-primitives`. This one belongs to the feature, so
 * it stays here — 16×16, 1px stroke, currentColor, no fill, butt caps.
 */

import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'

/** Stroke weight matching the product set's regular icons. */
const STROKE = 1

/**
 * Render the printer glyph.
 * @param props - square size and an extra class; color rides currentColor.
 * @returns the icon element.
 */
export function IconPrinterOutlineRegular({ size = 16, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      strokeWidth={STROKE}
    >
      {/* Feed tray: a sheet whose lower edge is hidden behind the body. */}
      <path d="M4.7 6.4V4.2C4.7 3.75 5.05 3.4 5.5 3.4H10.5C10.95 3.4 11.3 3.75 11.3 4.2V6.4" stroke="currentColor" />
      {/* Printer body. */}
      <path d="M3.5 6.4H12.5C13.16 6.4 13.7 6.94 13.7 7.6V9.9C13.7 10.56 13.16 11.1 12.5 11.1H3.5C2.84 11.1 2.3 10.56 2.3 9.9V7.6C2.3 6.94 2.84 6.4 3.5 6.4Z" stroke="currentColor" />
      {/* Output sheet, open at the body edge so no seam is drawn under it. */}
      <path d="M4.7 11.1V13C4.7 13.55 5.15 14 5.7 14H10.3C10.85 14 11.3 13.55 11.3 13V11.1" stroke="currentColor" />
      {/* Panel indicator. */}
      <path d="M10.4 8.55H11.6" stroke="currentColor" />
    </svg>
  )
}
