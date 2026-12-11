/**
 * The jump palette (#438): one key, Ctrl K (⌘K on a Mac), to go to a page or to one setting on
 * the Settings page, by typing part of its name.
 *
 * @remarks
 * A match on the name ranks first, then one on where it is, then the letters of the query in
 * order through the name ("setlog" finds "Log level"), as the redesign's palette ranks them.
 *
 * @packageDocumentation
 */

import type { Setting } from '@proxy/admin/web/api'
import { Icon, type IconName } from '@proxy/admin/web/icons'
import { useSettings } from '@proxy/admin/web/queries'
import { PAGES, pageHash, settingRowId } from '@proxy/admin/web/router'
import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from 'react'

/** One place the palette goes to. */
interface Destination {
  /** What it is called. */
  readonly label: string
  /** Where it is: a page's group, or `Settings · {key}`. */
  readonly where: string
  /** The hash that opens it. */
  readonly hash: string
  /** Its icon: the page's, or the settings icon for a setting. */
  readonly icon: IconName
  /** The element it brings into view on its page, for a setting. */
  readonly element?: string
}

/** How many destinations the palette lists at once. */
const SHOWN = 12
/** A rank past any match on the name. */
const WHERE_RANK = 300
/** A rank past any match on where it is. */
const LETTERS_RANK = 600

/**
 * Lists the palette's destinations: every page, then every setting.
 *
 * @param settings - the settings, once read
 * @returns the destinations
 */
function destinations(settings: readonly Setting[]): Destination[] {
  return [
    ...PAGES.map((page) => ({
      label: page.title,
      where: page.group,
      hash: pageHash(page.id),
      icon: page.icon
    })),
    ...settings.map((setting) => ({
      label: setting.label,
      where: `Settings · ${setting.key}`,
      hash: pageHash('settings', setting.key),
      icon: 'settings' as const,
      element: settingRowId(setting.key)
    }))
  ]
}

/**
 * Ranks a destination for a query: lower first, `undefined` for no match.
 *
 * @param destination - the destination
 * @param query - what was typed, lower case
 * @returns the rank
 */
function rank(destination: Destination, query: string): number | undefined {
  const label = destination.label.toLowerCase()
  const at = label.indexOf(query)
  if (at >= 0) return at
  const where = destination.where.toLowerCase().indexOf(query)
  if (where >= 0) return WHERE_RANK + where
  let next = 0
  let first = -1
  for (let position = 0; position < label.length && next < query.length; position += 1) {
    if (label[position] === query[next]) {
      if (first < 0) first = position
      next += 1
    }
  }
  return next === query.length ? LETTERS_RANK + first : undefined
}

/**
 * Picks the destinations a query matches, best first.
 *
 * @param all - every destination
 * @param query - what was typed
 * @returns the first {@link SHOWN} matches
 */
function matches(all: readonly Destination[], query: string): Destination[] {
  const wanted = query.trim().toLowerCase()
  if (wanted === '') return all.slice(0, SHOWN)
  return all
    .flatMap((destination) => {
      const ranked = rank(destination, wanted)
      return ranked === undefined ? [] : [{ destination, ranked }]
    })
    .toSorted((left, right) => left.ranked - right.ranked)
    .slice(0, SHOWN)
    .map((match) => match.destination)
}

/**
 * The palette, open: a query box over the matching destinations, the settings among them once
 * read. The arrows move, Enter goes, Escape or a click outside closes it.
 *
 * @param palette - closing it
 * @param palette.close - closes it
 * @returns the palette
 */
export function JumpPalette(palette: { readonly close: () => void }): ReactElement {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const settings = useSettings()
  const box = useRef<HTMLInputElement>(null)
  // The palette exists to be typed into the moment it opens.
  useEffect(() => {
    box.current?.focus()
  }, [])
  const shown = matches(destinations(settings.data?.settings ?? []), query)
  const go = (destination: Destination | undefined): void => {
    if (destination === undefined) return
    palette.close()
    // The page brings the element into view when the hash changes to it; picked again, the hash
    // doesn't change, so it is brought into view here (#450 review).
    if (window.location.hash === destination.hash && destination.element !== undefined) {
      document.getElementById(destination.element)?.focus()
    }
    window.location.hash = destination.hash
  }
  const onKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') setSelected((at) => Math.min(at + 1, shown.length - 1))
    else if (event.key === 'ArrowUp') setSelected((at) => Math.max(at - 1, 0))
    else if (event.key === 'Enter') go(shown[selected])
    else if (event.key === 'Escape') palette.close()
    else return
    event.preventDefault()
  }
  return (
    <div className="modal modal-open items-start pt-[11vh] backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Jump to a page or setting"
        className="modal-box max-w-[620px] overflow-hidden rounded-box border border-line-strong bg-base-100 p-0 shadow-2xl"
      >
        <label className="input input-ghost h-[52px] w-full rounded-none border-0 border-b border-line px-4 focus-within:outline-none">
          <Icon name="search" className="size-4 text-base-content/60" />
          <input
            ref={box}
            type="search"
            className="text-[15px] [&::-webkit-search-cancel-button]:hidden"
            aria-label="Page or setting"
            aria-controls="jump-results"
            placeholder="Jump to a view or a setting…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSelected(0)
            }}
            onKeyDown={onKey}
          />
          <kbd className="kbd kbd-xs">esc</kbd>
        </label>
        {shown.length === 0 ? (
          <p className="p-5 text-center text-[13px] text-base-content/60">
            Nothing matches “{query}”.
          </p>
        ) : (
          <ul
            id="jump-results"
            className="menu max-h-[52vh] w-full flex-nowrap overflow-y-auto p-1.5"
          >
            {shown.map((destination, position) => (
              <li key={destination.hash}>
                <button
                  type="button"
                  aria-current={position === selected ? 'true' : undefined}
                  // The theme's own active color barely shows on the box: the choice must.
                  className={`gap-2.5 rounded-[7px] py-2 text-sm ${position === selected ? 'menu-active bg-accent/20! text-base-content! ring-1 ring-accent/60' : 'text-base-content/85'}`}
                  onClick={() => {
                    go(destination)
                  }}
                >
                  <Icon
                    name={destination.icon}
                    className={`size-4 ${position === selected ? 'text-primary' : 'text-base-content/60'}`}
                  />
                  <span className="flex-1 text-left">{destination.label}</span>
                  <span className="font-mono text-[11px] text-base-content/50">
                    {destination.where}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3 border-t border-line px-3.5 py-2 text-[11.5px] text-base-content/60">
          <span className="flex items-center gap-1">
            <kbd className="kbd kbd-xs">↑</kbd>
            <kbd className="kbd kbd-xs">↓</kbd> move
          </span>
          <span className="flex items-center gap-1">
            <kbd className="kbd kbd-xs">↵</kbd> go
          </span>
          <span className="flex items-center gap-1">
            <kbd className="kbd kbd-xs">esc</kbd> close
          </span>
        </div>
      </div>
      <button type="button" className="modal-backdrop" aria-label="Close" onClick={palette.close} />
    </div>
  )
}
