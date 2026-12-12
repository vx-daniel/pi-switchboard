/**
 * The traffic timeline (#367), on the Stats and Overview pages: requests per bucket as a blue area,
 * a red dot on each bucket with a failed or rejected request, drawn by uPlot on a canvas in the
 * daisyUI theme's colors, with a small legend under it in place of uPlot's.
 *
 * @packageDocumentation
 */

import type { Usage } from '@proxy/admin/web/api'
import { type ReactElement, useEffect, useRef, useSyncExternalStore } from 'react'
import type UPlot from 'uplot'

/** The chart's height, in pixels. */
const CHART_HEIGHT = 220
/** Milliseconds in a second: uPlot's time axis is in seconds. */
const MS_PER_SECOND = 1000
/** The failure dots' radius, in CSS pixels. */
const DOT_RADIUS = 3
/** A full turn, in radians: a dot is drawn as a whole circle. */
const FULL_TURN = Math.PI + Math.PI
/** The requests line's width, in CSS pixels. */
const LINE_WIDTH = 1.8
/** The axis labels' size, in CSS pixels. */
const AXIS_FONT_PX = 10
/** The room kept for the requests axis's labels, in CSS pixels. */
const Y_AXIS_SIZE = 44
/** How much of the requests colour fills the area under the line, in percent. */
const FILL_PERCENT = 14
/** How much of the line colour the grid keeps, in percent: dim, as the mock draws it. */
const GRID_PERCENT = 50
/**
 * How much of the text colour the axis labels take, in percent, laid on the panel's own colour:
 * dim, as the mock draws them, yet solid and above 4.5:1 in both themes (about 7:1 in light).
 */
const AXIS_PERCENT = 70
/** The query the system's colour scheme answers; the theme, and so the chart's colours, follow it. */
const DARK_SCHEME = '(prefers-color-scheme: dark)'

/**
 * Reads a theme value for the canvas, which cannot read CSS variables itself.
 *
 * @param name - the variable, such as `--color-primary`
 * @returns its value
 */
function themeValue(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/**
 * Mixes a theme color with transparency, for the area's fill and the dim grid and labels.
 *
 * @param name - the color's variable
 * @param share - how much of the color is kept, in percent
 * @returns the CSS color
 */
function faded(name: string, share: number): string {
  return `color-mix(in srgb, ${themeValue(name)} ${String(share)}%, transparent)`
}

/**
 * Mixes a theme color into the panel's own color, for text that must stay solid on the canvas.
 *
 * @param name - the CSS variable, such as `--color-base-content`
 * @param share - how much of it, in percent
 * @returns a CSS color
 */
function onPanel(name: string, share: number): string {
  return `color-mix(in srgb, ${themeValue(name)} ${String(share)}%, ${themeValue('--color-base-100')})`
}

/**
 * Follows the system's colour scheme, so a chart drawn in one theme is drawn again in the other:
 * a canvas keeps the colours it was drawn with.
 *
 * @remarks
 * jsdom, the page tests' browser, has no `matchMedia`; there the scheme never changes.
 *
 * @returns whether the system prefers dark
 */
function usePrefersDark(): boolean {
  return useSyncExternalStore(
    (changed) => {
      if (typeof window.matchMedia !== 'function') return () => undefined
      const query = window.matchMedia(DARK_SCHEME)
      query.addEventListener('change', changed)
      return () => {
        query.removeEventListener('change', changed)
      }
    },
    () => typeof window.matchMedia === 'function' && window.matchMedia(DARK_SCHEME).matches
  )
}

/**
 * Lays the timeline out as uPlot's columns: the times, the requests, then the failed or rejected.
 *
 * @param timeline - the buckets
 * @returns the columns
 */
function timelineColumns(timeline: Usage['timeline']): UPlot.AlignedData {
  return [
    timeline.map((bucket) => Date.parse(bucket.start) / MS_PER_SECOND),
    timeline.map((bucket) => bucket.requests),
    timeline.map((bucket) => bucket.failed + bucket.rejected)
  ]
}

/**
 * Places the failure dots: each bucket with a failure or a rejection, at its time and on the
 * requests line, skipping a bucket the requests series has no value for.
 *
 * @param data - the chart's columns: the times, the requests, and the failed and rejected counts
 * @returns each dot's time and requests value
 */
export function failurePoints(data: UPlot.AlignedData): (readonly [number, number])[] {
  const [times, requests, failures] = data
  if (requests === undefined || failures === undefined) return []
  const points: (readonly [number, number])[] = []
  for (const [bucket, time] of times.entries()) {
    const requested = requests[bucket]
    if ((failures[bucket] ?? 0) > 0 && typeof requested === 'number') points.push([time, requested])
  }
  return points
}

/**
 * Draws a red dot on the requests line at each bucket with a failure, as uPlot's draw hook.
 *
 * @param plot - the chart
 */
function drawFailureDots(plot: UPlot): void {
  plot.ctx.save()
  plot.ctx.fillStyle = themeValue('--color-error')
  for (const [time, requested] of failurePoints(plot.data)) {
    plot.ctx.beginPath()
    plot.ctx.arc(
      plot.valToPos(time, 'x', true),
      plot.valToPos(requested, 'y', true),
      DOT_RADIUS * devicePixelRatio,
      0,
      FULL_TURN
    )
    plot.ctx.fill()
  }
  plot.ctx.restore()
}

/**
 * An axis in the mock's look: dim labels, a dim grid, no ticks.
 *
 * @param size - the room kept for its labels, if not uPlot's default
 * @returns the axis
 */
function axis(size?: number): UPlot.Axis {
  return {
    stroke: onPanel('--color-base-content', AXIS_PERCENT),
    font: `${String(AXIS_FONT_PX)}px ${themeValue('--font-sans')}`,
    grid: { stroke: faded('--color-line', GRID_PERCENT), width: 1 },
    ticks: { show: false },
    ...(size === undefined ? {} : { size })
  }
}

/**
 * Draws the timeline into an element, loading uPlot first.
 *
 * @remarks
 * Imported dynamically on purpose, not for a runtime-chosen module: uPlot reads browser APIs
 * (`matchMedia`) as soon as it loads, and only the pages with a chart need it, so it comes in its
 * own chunk and loads only when one draws.
 *
 * @param element - the chart's container
 * @param timeline - the buckets
 * @returns the chart, to destroy when the page leaves
 */
async function drawTimeline(element: HTMLElement, timeline: Usage['timeline']): Promise<UPlot> {
  const { default: Chart } = await import('uplot')
  return new Chart(
    {
      width: element.clientWidth,
      height: CHART_HEIGHT,
      legend: { show: false },
      cursor: { points: { show: false } },
      series: [
        {},
        {
          label: 'Requests',
          stroke: themeValue('--color-primary'),
          fill: faded('--color-primary', FILL_PERCENT),
          width: LINE_WIDTH,
          points: { show: false }
        },
        // Kept as data for the dots, never drawn as a line of its own.
        { label: 'Failed or rejected', show: false }
      ],
      axes: [axis(), axis(Y_AXIS_SIZE)],
      hooks: { draw: [drawFailureDots] }
    },
    timelineColumns(timeline),
    element
  )
}

/**
 * The legend under the chart: a short swatch and a word for each series.
 *
 * @returns the legend
 */
function Legend(): ReactElement {
  const swatch = 'mr-1.5 inline-block h-[3px] w-2.5 rounded-sm align-[2px]'
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3.5 text-xs text-base-content/70">
      <span>
        <i aria-hidden="true" className={`${swatch} bg-primary`} />
        requests
      </span>
      <span>
        <i aria-hidden="true" className={`${swatch} bg-error`} />
        failures
      </span>
    </div>
  )
}

/**
 * Shows the timeline and its legend.
 *
 * @param chart - the data
 * @param chart.timeline - the buckets
 * @returns the chart's container and the legend
 */
export function Timeline(chart: { readonly timeline: Usage['timeline'] }): ReactElement {
  const container = useRef<HTMLDivElement>(null)
  const prefersDark = usePrefersDark()
  useEffect(() => {
    const element = container.current
    if (element === null) return undefined
    const drawn = drawTimeline(element, chart.timeline)
    // The chart follows its container's width: the sidebar hidden (`s`) or the window resized.
    // jsdom, the page tests' browser, has no ResizeObserver; there the chart keeps its width.
    const resized =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => {
            void drawn.then((plot) => {
              plot.setSize({ width: element.clientWidth, height: CHART_HEIGHT })
              return plot
            })
          })
    resized?.observe(element)
    /** Removes the chart once it is drawn. */
    const remove = async (): Promise<void> => {
      ;(await drawn).destroy()
    }
    return () => {
      resized?.disconnect()
      void remove()
    }
    // The scheme is a dependency only so the chart is drawn again in the new theme's colours.
  }, [chart.timeline, prefersDark])
  return (
    <div>
      <div ref={container} aria-label="Requests over time" />
      <Legend />
    </div>
  )
}
