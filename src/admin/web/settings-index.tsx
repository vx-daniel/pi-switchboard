/**
 * The Settings page's section index (#445): each section's tone icon, a dot when one of its
 * settings waits for a reload or is off its default, and its count. It sits beside the sections and
 * follows the scroll; a click brings its section into view.
 *
 * @packageDocumentation
 */

import type { IconName } from '@proxy/admin/web/icons'
import { type Tone, ToneIcon } from '@proxy/admin/web/kit'
import type { ReactElement } from 'react'

/** A settings section as the page draws it: its heading, its look and when its settings apply. */
export interface SectionLook {
  /** The section's id: a setting's `section`, or `elsewhere` for the fields edited elsewhere. */
  readonly id: string
  /** The heading. */
  readonly title: string
  /** The line under the heading. */
  readonly sub: string
  /** The section's icon. */
  readonly icon: IconName
  /** The section's tone: its icon and its settings' icons take it. */
  readonly tone: Tone
  /** Whether its settings apply on a reload or on the next request. */
  readonly applies: 'restart' | 'live'
}

/** The sections, in the console's order; the last lists the fields edited elsewhere. */
export const SECTIONS: readonly SectionLook[] = [
  {
    id: 'server',
    title: 'Server',
    sub: 'where and how the proxy listens',
    icon: 'server',
    tone: 'blue',
    applies: 'restart'
  },
  {
    id: 'features',
    title: 'Features',
    sub: 'optional endpoints and behaviour',
    icon: 'zap',
    tone: 'teal',
    applies: 'restart'
  },
  {
    id: 'auth',
    title: 'Proxy auth',
    sub: 'the bearer token clients send',
    icon: 'key',
    tone: 'green',
    applies: 'live'
  },
  {
    id: 'models',
    title: 'Models',
    sub: 'which model ids clients see',
    icon: 'layers',
    tone: 'violet',
    applies: 'live'
  },
  {
    id: 'routing',
    title: 'Routing',
    sub: 'reserves and login fallback',
    icon: 'route',
    tone: 'cyan',
    applies: 'live'
  },
  {
    id: 'admin',
    title: 'Admin console',
    sub: "this console's own listener and who may use it",
    icon: 'monitor',
    tone: 'orange',
    applies: 'restart'
  },
  {
    id: 'elsewhere',
    title: 'Edited elsewhere',
    sub: 'config fields with their own screen',
    icon: 'folder',
    tone: 'slate',
    applies: 'live'
  }
]

/** One section's entry in the index: its counts and whether the filter keeps any of it. */
export interface IndexEntry {
  /** The section. */
  readonly look: SectionLook
  /** How many settings it holds, filter aside. */
  readonly count: number
  /** How many of them wait for a reload. */
  readonly waiting: number
  /** How many of them differ from their default. */
  readonly edited: number
  /** Whether the filter keeps any of its settings. */
  readonly shown: boolean
}

/**
 * Brings a section into view, at the top of the page's scroll.
 *
 * @param id - the section's id
 */
export function jumpTo(id: string): void {
  document.getElementById(`settings-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

/**
 * The index: one button per section, sticky beside the sections as the page scrolls.
 *
 * @param index - the entries, and what a click on one does
 * @param index.entries - the sections, in order
 * @param index.onJump - brings a section into view
 * @returns the index
 */
export function SettingsIndex(index: {
  readonly entries: readonly IndexEntry[]
  readonly onJump: (id: string) => void
}): ReactElement {
  return (
    <nav aria-label="Settings sections" className="sticky top-4 flex flex-col gap-0.5 self-start">
      {index.entries.map((section) => (
        <button
          key={section.look.id}
          type="button"
          className={`flex w-full items-center gap-2.5 rounded-field px-2 py-1.5 text-left text-[13.5px] text-base-content/70 hover:bg-raise hover:text-base-content ${section.shown ? '' : 'opacity-50'}`}
          onClick={() => {
            index.onJump(section.look.id)
          }}
        >
          <ToneIcon icon={section.look.icon} tone={section.look.tone} size="sm" />
          <span className="min-w-0 flex-1 truncate">{section.look.title}</span>
          {section.waiting === 0 ? null : (
            <span
              className="size-1.5 shrink-0 rounded-full bg-warning"
              title={`${section.waiting} wait for a reload`}
            />
          )}
          {section.edited === 0 ? null : (
            <span
              className="size-1.5 shrink-0 rounded-full bg-primary"
              title={`${section.edited} differ from their default`}
            />
          )}
          <span className="min-w-3 text-right font-mono text-[11.5px] text-base-content/50">
            {section.count}
          </span>
        </button>
      ))}
    </nav>
  )
}
