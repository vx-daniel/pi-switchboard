/**
 * The admin UI's building blocks, laid out after the redesign mock
 * (`docs/design/admin-ui-mock.html`) in the Viaanix One UI kit's look
 * (`docs/design/viaanix-ui-kit.html`), with daisyUI: the identity tones, the square icon badge,
 * the panel with its head, the figure tile, the status pill, the copyable ID chip and the window
 * switch. Every page builds from these, so a page looks right by using them rather than by
 * styling itself. Selection is a tint with a border in its colour, never a bar on one edge.
 *
 * @packageDocumentation
 */

import { Icon, type IconName } from '@proxy/admin/web/icons'
import { type ReactElement, type ReactNode, useState } from 'react'

/**
 * An identity tone: the color a page, a panel or a setting group is known by. It never means
 * urgency, which the pills' kinds carry.
 */
export type Tone = 'blue' | 'cyan' | 'teal' | 'green' | 'violet' | 'orange' | 'red' | 'slate'

/** Each tone's tint, its glyph's color and its border. */
const TONE_CLASSES: Readonly<Record<Tone, string>> = {
  blue: 'border-primary/35 bg-primary/15 text-primary',
  cyan: 'border-info/35 bg-info/15 text-info',
  teal: 'border-teal/35 bg-teal/15 text-teal',
  green: 'border-success/35 bg-success/15 text-success',
  violet: 'border-secondary/35 bg-secondary/15 text-secondary',
  orange: 'border-orange/35 bg-orange/15 text-orange',
  red: 'border-error/35 bg-error/15 text-error',
  slate: 'border-line bg-base-content/10 text-base-content/70'
}

/** The tone icon's sizes: the rail's, a panel head's, and the page title's. */
const TONE_ICON_SIZES = {
  sm: { box: 'size-[22px] rounded-md', glyph: 'size-[13px]' },
  md: { box: 'size-[26px] rounded-lg', glyph: 'size-3.5' },
  lg: { box: 'size-8 rounded-[10px]', glyph: 'size-4' }
} as const

/**
 * A square badge holding an icon in a tone: a page's, a panel's or a setting's identity.
 *
 * @param badge - the icon, its tone and its size
 * @param badge.icon - the icon
 * @param badge.tone - the tone
 * @param badge.size - `sm` (the rail), `md` (a panel head, the default) or `lg` (the page title)
 * @returns the badge
 */
export function ToneIcon(badge: {
  readonly icon: IconName
  readonly tone: Tone
  readonly size?: keyof typeof TONE_ICON_SIZES
}): ReactElement {
  const size = TONE_ICON_SIZES[badge.size ?? 'md']
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center border ${size.box} ${TONE_CLASSES[badge.tone]}`}
    >
      <Icon name={badge.icon} className={size.glyph} />
    </span>
  )
}

/**
 * A panel: the mock's card, with a head of a tone icon, a title, a line under it and the panel's
 * own actions on the right, then its body.
 *
 * @param panel - its head and body
 * @param panel.icon - the head's icon
 * @param panel.tone - the head's tone
 * @param panel.title - the title
 * @param panel.sub - the line under the title, if any
 * @param panel.actions - controls on the head's right, if any
 * @param panel.className - extra classes on the card, for its place in a grid
 * @param panel.children - the body
 * @returns the panel
 */
export function Panel(panel: {
  readonly icon: IconName
  readonly tone: Tone
  readonly title: ReactNode
  readonly sub?: ReactNode
  readonly actions?: ReactNode
  readonly className?: string
  readonly children?: ReactNode
}): ReactElement {
  return (
    <section
      className={`card min-w-0 rounded-box border border-line bg-base-100 ${panel.className ?? ''}`}
    >
      <div className="card-body gap-0 p-4">
        {/* The actions wrap under the title on a narrow screen rather than squeeze it to nothing. */}
        <header className="mb-3.5 flex flex-wrap items-start gap-3">
          <span className="-mt-0.5">
            <ToneIcon icon={panel.icon} tone={panel.tone} />
          </span>
          <div className="min-w-40 flex-1">
            <h2 className="text-[15px] font-bold">{panel.title}</h2>
            {panel.sub === undefined ? null : (
              <p className="mt-0.5 text-[12.5px] text-base-content/60">{panel.sub}</p>
            )}
          </div>
          {panel.actions === undefined ? null : (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              {panel.actions}
            </div>
          )}
        </header>
        {panel.children}
      </div>
    </section>
  )
}

/** How a figure reads: plain, good, a warning or bad. */
export type FigureLook = 'plain' | 'ok' | 'warn' | 'bad'

/** Each figure look's text color. */
const FIGURE_CLASSES: Readonly<Record<FigureLook, string>> = {
  plain: '',
  ok: 'text-success',
  warn: 'text-warning',
  bad: 'text-error'
}

/**
 * A figure tile: a small label with its icon, the figure in large mono type, and a line under it.
 * With an address it is a link, marked with an arrow.
 *
 * @param tile - the label, figure and line
 * @param tile.label - what the figure is
 * @param tile.icon - the label's icon
 * @param tile.tone - the icon's tone
 * @param tile.value - the figure
 * @param tile.unit - small text after the figure, if any
 * @param tile.look - how the figure reads, `plain` by default
 * @param tile.foot - the line under it (a change against before), if any
 * @param tile.href - where the tile leads, if anywhere
 * @param tile.title - a hint on hover, if any
 * @returns the tile
 */
export function StatTile(tile: {
  readonly label: string
  readonly icon: IconName
  readonly tone: Tone
  readonly value: ReactNode
  readonly unit?: ReactNode
  readonly look?: FigureLook
  readonly foot?: ReactNode
  readonly href?: string
  readonly title?: string
}): ReactElement {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-xs font-medium text-base-content/60">
        <ToneIcon icon={tile.icon} tone={tile.tone} size="sm" />
        {tile.label}
        {tile.href === undefined ? null : (
          <Icon name="arrow-r" className="ml-auto size-3.5 text-base-content/60" />
        )}
      </span>
      <span
        className={`font-id text-[28px] leading-9 font-bold tracking-tight whitespace-nowrap ${FIGURE_CLASSES[tile.look ?? 'plain']}`}
      >
        {tile.value}
        {tile.unit === undefined ? null : (
          <small className="ml-1.5 text-[13px] font-medium text-base-content/60">{tile.unit}</small>
        )}
      </span>
      {tile.foot === undefined ? null : (
        <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-base-content/70">
          {tile.foot}
        </span>
      )}
    </>
  )
  const frame = 'grid min-w-0 gap-1.5 rounded-box border border-line bg-base-100 px-4 py-3.5'
  if (tile.href === undefined) {
    return (
      <div className={frame} title={tile.title}>
        {body}
      </div>
    )
  }
  return (
    <a
      href={tile.href}
      title={tile.title}
      className={`${frame} transition-colors hover:border-line-accent hover:bg-raise`}
    >
      {body}
    </a>
  )
}

/** A pill's kind: what state it reports. */
export type PillKind = 'ok' | 'warn' | 'bad' | 'info' | 'mute' | 'plain'

/** Each pill kind's colors. */
const PILL_CLASSES: Readonly<Record<PillKind, string>> = {
  ok: 'border-success/40 bg-success/10 text-success',
  warn: 'border-warning/40 bg-warning/10 text-warning',
  bad: 'border-error/45 bg-error/10 text-error',
  info: 'border-primary/45 bg-primary/10 text-primary',
  mute: 'border-line bg-transparent text-base-content/60',
  plain: 'border-line bg-raise text-base-content/80'
}

/**
 * A status pill: a short state word, with a dot when it reports a live state.
 *
 * @param pill - its kind, dot and text
 * @param pill.kind - what state it reports
 * @param pill.dot - whether it leads with a dot
 * @param pill.title - a hint on hover, if any
 * @param pill.children - the words
 * @returns the pill
 */
export function Pill(pill: {
  readonly kind: PillKind
  readonly dot?: boolean
  readonly title?: string
  readonly children: ReactNode
}): ReactElement {
  return (
    <span
      title={pill.title}
      className={`badge badge-sm h-auto gap-1.5 rounded-full border py-0.5 pr-2.5 pl-2 text-xs leading-[18px] font-semibold whitespace-nowrap ${PILL_CLASSES[pill.kind]}`}
    >
      {pill.dot === true ? (
        <span aria-hidden="true" className="size-[7px] shrink-0 rounded-full bg-current" />
      ) : null}
      {pill.children}
    </span>
  )
}

/** What a copy button says after it was pressed. */
type CopyNote = 'idle' | 'copied' | 'failed'

/**
 * Copies text to the clipboard.
 *
 * @param text - what to copy
 * @returns whether the browser let it be copied
 */
async function copyText(text: string): Promise<CopyNote> {
  try {
    await navigator.clipboard.writeText(text)
    return 'copied'
  } catch {
    return 'failed'
  }
}

/**
 * A button that copies text, and says whether it did: a small icon inside a chip, or a labelled
 * button on a panel's head.
 *
 * @param copy - what to copy and how the button looks
 * @param copy.text - the text
 * @param copy.label - what the text is, for the button's name
 * @param copy.compact - whether it is the icon alone, inside a chip
 * @returns the button
 */
export function CopyButton(copy: {
  readonly text: string
  readonly label: string
  readonly compact?: boolean
}): ReactElement {
  const [note, setNote] = useState<CopyNote>('idle')
  const words: Record<CopyNote, string> = { idle: 'Copy', copied: 'Copied', failed: 'Copy failed' }
  const compact = copy.compact === true
  return (
    <button
      type="button"
      aria-label={`Copy ${copy.label}`}
      title={compact ? words[note] : undefined}
      className={
        compact
          ? 'btn btn-ghost btn-xs btn-square size-5 min-h-0 text-base-content/60 hover:text-base-content'
          : 'btn btn-sm border-line-strong bg-base-100'
      }
      onClick={() => {
        void copyText(copy.text).then(setNote)
      }}
    >
      <Icon name={note === 'copied' ? 'check' : 'copy'} className="size-3.5" />
      {compact ? null : words[note]}
    </button>
  )
}

/**
 * An ID chip: mono text in a small raised box, with a copy button inside it.
 *
 * @param chip - the text, and whether it copies
 * @param chip.text - the ID
 * @param chip.copy - whether it carries a copy button, `true` by default
 * @returns the chip
 */
export function Chip(chip: { readonly text: string; readonly copy?: boolean }): ReactElement {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-field border border-line bg-raise py-1 pr-2 pl-2.5 font-id text-xs">
      <span className="truncate">{chip.text}</span>
      {chip.copy === false ? null : <CopyButton text={chip.text} label={chip.text} compact />}
    </span>
  )
}

/**
 * A switch between a few options, drawn as the mock's rounded group (Today, Week, 30 days).
 *
 * @typeParam T - the options' values
 * @param segmented - its name, options and choice
 * @param segmented.label - what it picks, for assistive technology
 * @param segmented.options - the options, in order
 * @param segmented.value - the one picked
 * @param segmented.onPick - picks one
 * @returns the switch
 */
export function Segmented<T extends string>(segmented: {
  readonly label: string
  readonly options: readonly { readonly value: T; readonly label: string }[]
  readonly value: T
  readonly onPick: (value: T) => void
}): ReactElement {
  return (
    <div
      role="group"
      aria-label={segmented.label}
      className="tabs tabs-box tabs-sm shrink-0 rounded-[10px] border border-line-strong bg-base-200 p-[3px]"
    >
      {segmented.options.map((option) => {
        const picked = option.value === segmented.value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={picked}
            className={`tab h-8 rounded-[7px] px-3 text-[13px] font-semibold ${picked ? 'tab-active bg-base-100! text-base-content shadow-sm' : 'text-base-content/70'}`}
            onClick={() => {
              segmented.onPick(option.value)
            }}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * A note under a panel's body: an info icon and a dim line.
 *
 * @param hint - the text
 * @param hint.children - the text
 * @returns the note
 */
export function Hint(hint: { readonly children: ReactNode }): ReactElement {
  return (
    <p className="mt-3 flex items-start gap-1.5 text-[12.5px] text-base-content/60">
      <Icon name="info" className="mt-0.5 size-3.5" />
      <span>{hint.children}</span>
    </p>
  )
}
