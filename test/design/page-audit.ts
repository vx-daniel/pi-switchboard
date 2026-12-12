/**
 * What the design check reads inside the admin page: run in the browser by Playwright's
 * `page.evaluate`, so {@link auditPage} must use nothing from outside its own body. It only
 * measures; `kit-rules.ts` judges the measurements in Node.
 *
 * @packageDocumentation
 */

/** A colour as sRGB bytes and an alpha: `[red, green, blue, alpha]`, alpha from 0 to 1. */
export type Rgba = readonly [number, number, number, number]

/** One visible inset shadow layer. */
export interface InsetLayer {
  readonly offsetX: number
  readonly offsetY: number
  readonly blur: number
}

/** The text an element draws itself, and what is behind it. */
export interface DrawnText {
  /** Its colour. */
  readonly color: Rgba
  /** The background colours from the element up to the root, the element's first. */
  readonly backgrounds: readonly Rgba[]
  /** The product of the opacities from the element up to the root. */
  readonly opacity: number
  /** Its size, in CSS pixels. */
  readonly fontSize: number
  /** Its weight, such as 400 or 700. */
  readonly fontWeight: number
}

/** One visible element, as drawn. */
export interface DrawnElement {
  /** Its tag and the start of its text, to name it in a failure. */
  readonly name: string
  /** Whether it is a keyboard key (`kbd`), which daisyUI draws as a keycap with a deeper bottom. */
  readonly keycap: boolean
  /** Its border widths in pixels: left, right, top, bottom. */
  readonly borders: readonly [number, number, number, number]
  /** Its visible inset shadow layers. */
  readonly insetLayers: readonly InsetLayer[]
  /** The text it draws itself, or `null` when it draws none, is hidden from assistive technology or disabled. */
  readonly text: DrawnText | null
}

/** One view, as {@link auditPage} reads it. */
export interface PageAudit {
  /** The page's ground: the shell's background colour, as `rgb(…)`. */
  readonly pageBackground: string
  /** The distinct background colours of the page's panels. */
  readonly panelBackgrounds: readonly string[]
  /** The rail's background colour. */
  readonly railBackground: string
  /** The body's font family list. */
  readonly bodyFont: string
  /** The page title's font family list, or `null` without one. */
  readonly titleFont: string | null
  /** The families of the fonts the page loaded. */
  readonly loadedFonts: readonly string[]
  /** How far the document scrolls sideways, in pixels; 0 or less when it does not. */
  readonly overflowX: number
  /** Headings with text but no width, squeezed out by what sits beside them. */
  readonly squeezedHeadings: readonly string[]
  /** Every visible element. */
  readonly elements: readonly DrawnElement[]
}

/**
 * Reads the distinct colours drawn in the traffic chart's left strip, where its requests axis
 * writes its labels: what a reader sees of them, since a canvas's text is out of the DOM's reach.
 *
 * @remarks
 * Pixels nothing was drawn on are left out; the panel shows through there.
 *
 * @returns each distinct colour, empty when no chart is drawn
 */
export function axisPixels(): Rgba[] {
  const CHANNEL_MAX = 255
  const CHANNELS = 4
  const STRIP_CSS_PX = 40
  const canvas = document.querySelector<HTMLCanvasElement>('.uplot canvas')
  const context = canvas?.getContext('2d')
  if (canvas === null || context === null || context === undefined) return []
  const scale = canvas.width / canvas.clientWidth
  const { data } = context.getImageData(0, 0, Math.round(STRIP_CSS_PX * scale), canvas.height)
  const seen = new Map<string, Rgba>()
  for (let offset = 0; offset < data.length; offset += CHANNELS) {
    const [red = 0, green = 0, blue = 0, alpha = 0] = data.subarray(offset, offset + CHANNELS)
    if (alpha > 0) {
      seen.set(`${red},${green},${blue},${alpha}`, [red, green, blue, alpha / CHANNEL_MAX])
    }
  }
  return [...seen.values()]
}

/**
 * Reads the page as it is drawn now: its grounds and type, its sideways scroll, and each visible
 * element's borders, inset shadows and text.
 *
 * @remarks
 * Colours are read through a canvas, which turns any CSS colour (`oklab()`, `color-mix()`) into
 * sRGB bytes.
 *
 * @returns the measurements
 */
export function auditPage(): PageAudit {
  const CHANNEL_MAX = 255
  const NAME_CHARS = 40
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (canvas === null) throw new Error('no 2D canvas')
  const rgba = (css: string): Rgba => {
    canvas.clearRect(0, 0, 1, 1)
    canvas.fillStyle = '#000'
    canvas.fillStyle = css
    canvas.fillRect(0, 0, 1, 1)
    const [red = 0, green = 0, blue = 0, alpha = 0] = canvas.getImageData(0, 0, 1, 1).data
    return [red, green, blue, alpha / CHANNEL_MAX]
  }
  const ancestry = (element: Element): Element[] => {
    const chain: Element[] = []
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      chain.push(node)
    }
    return chain
  }
  const insetLayers = (boxShadow: string): InsetLayer[] =>
    boxShadow
      .split(/,(?![^(]*\))/u)
      .filter((layer) => layer.includes('inset'))
      .filter((layer) => rgba(layer.replaceAll(/-?[\d.]+px|inset/gu, '').trim())[3] > 0)
      .map((layer) => {
        const [offsetX = 0, offsetY = 0, blur = 0] = (layer.match(/-?[\d.]+px/gu) ?? []).map(
          Number.parseFloat
        )
        return { offsetX, offsetY, blur }
      })
  const textOf = (element: Element, style: CSSStyleDeclaration): DrawnText | null => {
    const drawsText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== ''
    )
    if (!drawsText) return null
    if (element.closest('[aria-hidden="true"], :disabled, .btn-disabled') !== null) return null
    const chain = ancestry(element)
    return {
      color: rgba(style.color),
      backgrounds: chain.map((node) => rgba(getComputedStyle(node).backgroundColor)),
      opacity: chain.reduce((product, node) => product * Number(getComputedStyle(node).opacity), 1),
      fontSize: Number.parseFloat(style.fontSize),
      fontWeight: Number(style.fontWeight)
    }
  }

  const elements: DrawnElement[] = []
  for (const element of document.querySelectorAll('body *')) {
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const hidden = style.visibility === 'hidden' || style.display === 'none'
    if (box.width === 0 || box.height === 0 || hidden || Number(style.opacity) === 0) continue
    elements.push({
      name: `${element.tagName.toLowerCase()} "${element.textContent.trim().slice(0, NAME_CHARS)}"`,
      keycap: element.matches('kbd'),
      borders: [
        Number.parseFloat(style.borderLeftWidth),
        Number.parseFloat(style.borderRightWidth),
        Number.parseFloat(style.borderTopWidth),
        Number.parseFloat(style.borderBottomWidth)
      ],
      insetLayers: insetLayers(style.boxShadow),
      text: textOf(element, style)
    })
  }

  const background = (selector: string): string => {
    const element = document.querySelector(selector)
    return element === null ? 'missing' : getComputedStyle(element).backgroundColor
  }
  const title = document.querySelector('h1')
  return {
    pageBackground: background('.drawer'),
    panelBackgrounds: [
      ...new Set(
        [...document.querySelectorAll('main section.card')].map(
          (panel) => getComputedStyle(panel).backgroundColor
        )
      )
    ],
    railBackground: background('aside[data-theme]'),
    bodyFont: getComputedStyle(document.body).fontFamily,
    titleFont: title === null ? null : getComputedStyle(title).fontFamily,
    loadedFonts: [...document.fonts]
      .filter((font) => font.status === 'loaded')
      .map((font) => font.family.replaceAll('"', '')),
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    squeezedHeadings: [...document.querySelectorAll('main h1, main h2, main h3')]
      .filter((heading) => heading.textContent.trim() !== '')
      .filter((heading) => heading.checkVisibility() && heading.getBoundingClientRect().width < 1)
      .map((heading) => heading.textContent.trim()),
    elements
  }
}
