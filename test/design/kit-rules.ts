/**
 * The design check's judgements of what `page-audit.ts` read: a bar on one edge, which the admin
 * UI never draws (it marks selection with a whole border), and text below WCAG AA contrast.
 *
 * @packageDocumentation
 */

import type { DrawnElement, DrawnText, Rgba } from './page-audit'

/** A border at least this wide on one edge only is a bar, not an outline. */
const BAR_PX = 2
/** The edges, in the order `DrawnElement.borders` holds them. */
const EDGES = ['left', 'right', 'top', 'bottom'] as const
/** sRGB's largest channel byte. */
const CHANNEL_MAX = 255
/** sRGB to linear light: where the straight segment ends. */
const LINEAR_KNEE = 0.04045
/** sRGB to linear light: the straight segment's divisor. */
const LINEAR_SLOPE = 12.92
/** sRGB to linear light: the curve's offset. */
const GAMMA_OFFSET = 0.055
/** sRGB to linear light: the curve's scale. */
const GAMMA_SCALE = 1.055
/** sRGB to linear light: the curve's exponent. */
const GAMMA = 2.4
/** WCAG 2.2 relative luminance: red's weight. */
const RED_WEIGHT = 0.2126
/** WCAG 2.2 relative luminance: green's weight. */
const GREEN_WEIGHT = 0.7152
/** WCAG 2.2 relative luminance: blue's weight. */
const BLUE_WEIGHT = 0.0722
/** WCAG 2.2 contrast: the flare added to each luminance. */
const FLARE = 0.05
/** WCAG AA: the contrast normal text needs. */
const NORMAL_TEXT_RATIO = 4.5
/** WCAG AA: the contrast large text needs. */
const LARGE_TEXT_RATIO = 3
/** WCAG's large text: 18 pt, in CSS pixels. */
const LARGE_TEXT_PX = 24
/** WCAG's large text when bold: 14 pt, in CSS pixels. */
const LARGE_BOLD_TEXT_PX = 18.66
/** The weight from which text counts as bold. */
const BOLD_WEIGHT = 700
/** Decimals a ratio is reported with. */
const RATIO_DECIMALS = 2
/** Opaque white, what an unpainted page shows. */
const WHITE: Rgba = [CHANNEL_MAX, CHANNEL_MAX, CHANNEL_MAX, 1]

/**
 * Finds the elements marked by a bar on one edge: one border wider than the others and at least
 * {@link BAR_PX}, or an unblurred inset shadow moved along one axis only.
 *
 * @remarks
 * daisyUI's keyboard key is drawn as a keycap with a deeper bottom edge, which marks nothing, so
 * it is left out.
 *
 * @param elements - the page's visible elements
 * @returns each bar, named by its element and edge
 */
export function edgeBars(elements: readonly DrawnElement[]): string[] {
  const bars: string[] = []
  for (const element of elements) {
    if (element.keycap) continue
    const widest = Math.max(...element.borders)
    const alone = element.borders.filter((width) => width === widest).length === 1
    if (widest >= BAR_PX && alone) {
      bars.push(
        `${element.name}: ${String(widest)}px ${EDGES[element.borders.indexOf(widest)] ?? ''} border`
      )
    }
    const shadowBar = element.insetLayers.some(
      (layer) => layer.blur === 0 && (layer.offsetX === 0) !== (layer.offsetY === 0)
    )
    if (shadowBar) bars.push(`${element.name}: one-sided inset shadow`)
  }
  return bars
}

/**
 * Lays a colour with alpha over an opaque one.
 *
 * @param top - the colour on top
 * @param under - the opaque colour under it
 * @returns the opaque result
 */
function composite(top: Rgba, under: Rgba): Rgba {
  const alpha = top[3]
  const [red = 0, green = 0, blue = 0] = [top[0], top[1], top[2]].map(
    (channel, index) => channel * alpha + (under[index] ?? 0) * (1 - alpha)
  )
  return [red, green, blue, 1]
}

/**
 * WCAG 2.2's relative luminance of an opaque colour.
 *
 * @param color - the colour
 * @returns its luminance, from 0 (black) to 1 (white)
 */
function relativeLuminance(color: Rgba): number {
  const [red = 0, green = 0, blue = 0] = [color[0], color[1], color[2]].map((channel) => {
    const value = channel / CHANNEL_MAX
    return value <= LINEAR_KNEE
      ? value / LINEAR_SLOPE
      : ((value + GAMMA_OFFSET) / GAMMA_SCALE) ** GAMMA
  })
  return RED_WEIGHT * red + GREEN_WEIGHT * green + BLUE_WEIGHT * blue
}

/**
 * The contrast of a piece of text against what is behind it, as WCAG 2.2 measures it.
 *
 * @param text - the text as drawn
 * @returns the ratio, from 1 to 21
 */
function contrastOf(text: DrawnText): number {
  const behind = text.backgrounds
    .toReversed()
    .reduce((ground, layer) => (layer[3] > 0 ? composite(layer, ground) : ground), WHITE)
  const ink = composite(
    [text.color[0], text.color[1], text.color[2], text.color[3] * text.opacity],
    behind
  )
  const [lighter = 0, darker = 0] = [relativeLuminance(ink), relativeLuminance(behind)].toSorted(
    (first, second) => second - first
  )
  return (lighter + FLARE) / (darker + FLARE)
}

/**
 * Reads an `rgb(r, g, b)` colour, as the browser reports a computed colour.
 *
 * @param css - the colour
 * @returns it, opaque
 * @throws Error when it is not in that form
 */
export function rgbOf(css: string): Rgba {
  const [red, green, blue] = (css.match(/\d+/gu) ?? []).map(Number)
  if (red === undefined || green === undefined || blue === undefined) {
    throw new Error(`not an rgb() colour: ${css}`)
  }
  return [red, green, blue, 1]
}

/**
 * The strongest contrast any of these pixels makes against an opaque ground, each laid over it:
 * for canvas text, the stroke a reader sees at its full colour.
 *
 * @param pixels - the drawn pixels, with their alpha
 * @param ground - what is behind them
 * @returns the highest ratio, or 1 when there are none
 */
export function strongestContrast(pixels: readonly Rgba[], ground: Rgba): number {
  return pixels.reduce((strongest, pixel) => {
    const ratio = contrastOf({
      color: pixel,
      backgrounds: [ground],
      opacity: 1,
      fontSize: 0,
      fontWeight: 0
    })
    return Math.max(strongest, ratio)
  }, 1)
}

/**
 * Finds the text below WCAG AA contrast: 4.5:1, or 3:1 for large text.
 *
 * @param elements - the page's visible elements
 * @returns each failure, named by its element, with its ratio and the one it needs
 */
export function lowContrast(elements: readonly DrawnElement[]): string[] {
  const failures: string[] = []
  for (const element of elements) {
    if (element.text === null) continue
    const { fontSize, fontWeight } = element.text
    const large =
      fontSize >= LARGE_TEXT_PX || (fontSize >= LARGE_BOLD_TEXT_PX && fontWeight >= BOLD_WEIGHT)
    const needed = large ? LARGE_TEXT_RATIO : NORMAL_TEXT_RATIO
    const ratio = contrastOf(element.text)
    if (ratio < needed) {
      failures.push(
        `${element.name}: ${ratio.toFixed(RATIO_DECIMALS)}:1, needs ${String(needed)}:1`
      )
    }
  }
  return failures
}
