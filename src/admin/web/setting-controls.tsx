/**
 * The Settings page's controls (#367, phase 2, drawn after the mock #445): one per kind of input a
 * setting takes, each holding its edit until saved. A switch or a choice saves at once; text,
 * numbers, lists and maps save with their button.
 *
 * @packageDocumentation
 */

import type { Setting, SettingInput } from '@proxy/admin/web/api'
import { Icon } from '@proxy/admin/web/icons'
import { type ChangeEvent, type ReactElement, useState } from 'react'
import * as z from 'zod'

/** What every control is given. */
export interface ControlProps<Input extends SettingInput['kind']> {
  readonly setting: Setting & { readonly input: Extract<SettingInput, { kind: Input }> }
  /** Saves a new value. */
  readonly save: (value: unknown) => void
  /** Whether a save is under way. */
  readonly busy: boolean
}

/** A list of names. */
const NamesSchema = z.array(z.string().trim())
/** A map of names to text or shares: the provider prefixes or the quota reserve. */
const NameMapSchema = z.record(z.string().trim(), z.union([z.string().trim(), z.number()]))

/** The unit a number setting shows after its box, by key. */
const UNITS: Readonly<Record<string, string>> = { maxBodySizeMb: 'MB', upstreamTimeoutSec: 's' }

/** A choice of this many options or fewer is a segmented switch; more is a select. */
const SEGMENT_LIMIT = 4

/** The decimal places a quota share shows. */
const SHARE_DECIMALS = 2

/**
 * The Save button the edits with one share.
 *
 * @param button - whether it is busy or has nothing to save
 * @param button.busy - whether a save is under way
 * @param button.onSave - saves the edit
 * @returns the button
 */
function SaveButton(button: { readonly busy: boolean; readonly onSave: () => void }): ReactElement {
  return (
    <button type="button" className="btn btn-sm" disabled={button.busy} onClick={button.onSave}>
      Save
    </button>
  )
}

/**
 * A text setting: the bind address.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function TextControl(control: ControlProps<'text'>): ReactElement {
  const saved = control.setting.value
  const [text, setText] = useState(typeof saved === 'string' ? saved : '')
  return (
    <div className="flex gap-2">
      <input
        className="input input-sm w-64 border-line-strong bg-base-100 font-mono"
        aria-label={control.setting.label}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
        }}
      />
      <SaveButton busy={control.busy} onSave={() => control.save(text)} />
    </div>
  )
}

/**
 * The logins or org/team names: a chip per entry with a remove, and an input with an add button;
 * saved with its button.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function LoginsControl(control: ControlProps<'logins'>): ReactElement {
  const saved = NamesSchema.safeParse(control.setting.value)
  const [names, setNames] = useState<string[]>(saved.success ? saved.data : [])
  const [draft, setDraft] = useState('')
  const label = control.setting.label
  const add = (): void => {
    const name = draft.trim()
    if (name !== '' && !names.includes(name)) setNames([...names, name])
    setDraft('')
  }
  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {names.length === 0 ? <span className="text-sm text-base-content/60">none</span> : null}
        {names.map((login) => (
          <span
            key={login}
            className="inline-flex items-center gap-1 rounded-field border border-line bg-raise py-0.5 pr-1 pl-2 font-id text-xs"
          >
            {login}
            <button
              type="button"
              className="btn btn-ghost btn-xs btn-square size-5 min-h-0"
              aria-label={`Remove ${login}`}
              onClick={() => {
                setNames(names.filter((kept) => kept !== login))
              }}
            >
              <Icon name="x" className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          className="input input-sm w-64 border-line-strong bg-base-100 font-mono"
          aria-label={`Add to ${label}`}
          placeholder="login or org/team"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            add()
          }}
        />
        <button type="button" className="btn btn-ghost btn-sm" onClick={add}>
          <Icon name="plus" className="size-3.5" />
          Add
        </button>
        <SaveButton busy={control.busy} onSave={() => control.save(names)} />
      </div>
    </div>
  )
}

/**
 * A whole number within the setting's bounds, right-aligned in a narrow box with its unit after it.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function IntControl(control: ControlProps<'int'>): ReactElement {
  const saved = control.setting.value
  const [text, setText] = useState(typeof saved === 'number' ? String(saved) : '')
  const { min, max } = control.setting.input
  const unit = UNITS[control.setting.key]
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        className="input input-sm w-24 border-line-strong bg-base-100 text-right font-id"
        aria-label={control.setting.label}
        min={min}
        max={max}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
        }}
      />
      {unit === undefined ? null : <span className="text-sm text-base-content/60">{unit}</span>}
      <SaveButton busy={control.busy} onSave={() => control.save(Number(text))} />
    </div>
  )
}

/**
 * A switch, saved as it is flipped.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function SwitchControl(control: ControlProps<'switch'>): ReactElement {
  const on = control.setting.value === true
  return (
    <input
      type="checkbox"
      className="toggle toggle-sm toggle-primary"
      aria-label={control.setting.label}
      checked={on}
      disabled={control.busy}
      onChange={() => {
        control.save(!on)
      }}
    />
  )
}

/**
 * One of a list, saved as it is picked: a segmented switch for a few options, a select for more.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function ChoiceControl(control: ControlProps<'choice'>): ReactElement {
  const { setting, busy, save } = control
  const { options } = setting.input
  const current = String(setting.value)
  if (options.length > SEGMENT_LIMIT) {
    return (
      <select
        className="select select-sm w-56 border-line-strong bg-base-100"
        aria-label={setting.label}
        value={current}
        disabled={busy}
        onChange={(event) => {
          save(event.target.value)
        }}
      >
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    )
  }
  return (
    <div role="group" aria-label={setting.label} className="join">
      {options.map((option) => {
        const picked = option === current
        return (
          <button
            key={option}
            type="button"
            aria-pressed={picked}
            disabled={busy}
            className={`btn btn-sm join-item font-normal ${picked ? 'btn-primary btn-active' : 'btn-ghost border-line-strong bg-base-100'}`}
            onClick={() => {
              // Picking the value it already holds saves nothing.
              if (!picked) save(option)
            }}
          >
            {option}
          </button>
        )
      })}
    </div>
  )
}

/** A list of more options than this is a long list: picked items as removable chips and an add select. */
export const LONG_LIST_OPTIONS = 8

/**
 * The picked items of a long list: each a chip with a remove, and an add select of the rest.
 *
 * @param list - the list's label, its options, what is picked and how a change is sent
 * @param list.label - the setting's label
 * @param list.options - every option
 * @param list.ticked - what is picked
 * @param list.onChange - called with the new picked set
 * @returns the picked chips and the add control
 */
function PickedList(list: {
  readonly label: string
  readonly options: readonly string[]
  readonly ticked: ReadonlySet<string>
  readonly onChange: (next: Set<string>) => void
}): ReactElement {
  const [draft, setDraft] = useState('')
  const unpicked = list.options.filter((option) => !list.ticked.has(option))
  const add = (): void => {
    list.onChange(new Set([...list.ticked, draft]))
    setDraft('')
  }
  return (
    <>
      <div role="group" aria-label={list.label} className="flex flex-wrap gap-1.5">
        {list.ticked.size === 0 ? <span className="text-sm text-base-content/60">none</span> : null}
        {[...list.ticked].map((pick) => (
          <span
            key={pick}
            className="inline-flex items-center gap-1 rounded-field border border-line bg-raise py-0.5 pr-1 pl-2 font-id text-xs"
          >
            {pick}
            <button
              type="button"
              className="btn btn-ghost btn-xs btn-square size-5 min-h-0"
              aria-label={`Remove ${pick}`}
              onClick={() => {
                const next = new Set(list.ticked)
                next.delete(pick)
                list.onChange(next)
              }}
            >
              <Icon name="x" className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <select
          className="select select-sm w-80 border-line-strong bg-base-100 font-mono"
          aria-label={`Add to ${list.label}`}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
          }}
        >
          <option value="">Choose one to add</option>
          {unpicked.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={draft === ''}
          onClick={add}
        >
          <Icon name="plus" className="size-3.5" />
          Add
        </button>
      </div>
    </>
  )
}

/**
 * Any number of a list: the login fallback's failures, the custom models. A short list is a chip
 * per option, with a check when it is picked; a long one (more than `LONG_LIST_OPTIONS`) is the
 * picked items as removable chips and an add select. Saved with its button.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function ManyControl(control: ControlProps<'many'>): ReactElement {
  const saved = NamesSchema.safeParse(control.setting.value)
  const [ticked, setTicked] = useState(new Set(saved.success ? saved.data : []))
  const options = [...new Set([...control.setting.input.options, ...ticked])]
  return (
    <div className="flex w-full flex-col gap-2">
      {control.setting.input.options.length > LONG_LIST_OPTIONS ? (
        <PickedList
          label={control.setting.label}
          options={options}
          ticked={ticked}
          onChange={setTicked}
        />
      ) : (
        <div role="group" aria-label={control.setting.label} className="flex flex-wrap gap-1.5">
          {options.map((option) => {
            const on = ticked.has(option)
            return (
              <button
                key={option}
                type="button"
                aria-pressed={on}
                className={`btn btn-xs rounded-full font-id font-normal ${on ? 'btn-primary btn-active' : 'btn-ghost border-line-strong bg-base-100'}`}
                onClick={() => {
                  const next = new Set(ticked)
                  if (next.has(option)) next.delete(option)
                  else next.add(option)
                  setTicked(next)
                }}
              >
                {on ? <Icon name="check" className="size-3" /> : null}
                {option}
              </button>
            )
          })}
        </div>
      )}
      <div>
        <SaveButton busy={control.busy} onSave={() => control.save([...ticked])} />
      </div>
    </div>
  )
}

/**
 * The reading of a share: its value to two places, or `none` at 0 (which the save drops).
 *
 * @param entered - the share as typed or slid
 * @returns the share as shown
 */
function shareText(entered: string): string {
  return Number(entered) > 0 ? Number(entered).toFixed(SHARE_DECIMALS) : 'none'
}

/**
 * One owner's line in a map: its name, a slider and reading for a share, or a text box.
 *
 * @param row - the owner, what it holds and how a change is sent
 * @param row.label - the setting's label
 * @param row.owner - the owner's name
 * @param row.entered - what the owner holds, as typed
 * @param row.numbers - whether the values are shares
 * @param row.onEntered - called with the new text
 * @returns the line
 */
function MapRow(row: {
  readonly label: string
  readonly owner: string
  readonly entered: string
  readonly numbers: boolean
  readonly onEntered: (entered: string) => void
}): ReactElement {
  const { label, owner, entered, numbers, onEntered } = row
  const change = (event: ChangeEvent<HTMLInputElement>): void => {
    onEntered(event.target.value)
  }
  return (
    <label className="flex items-center gap-3 text-sm">
      <span className="w-44 truncate font-id text-xs">{owner}</span>
      {numbers ? (
        <input
          type="range"
          className="range range-xs flex-1 text-primary"
          min={0}
          max={1}
          step={0.05}
          aria-label={`${label}: ${owner}`}
          value={Number(entered)}
          onChange={change}
        />
      ) : (
        <input
          className="input input-xs w-40"
          aria-label={`${label}: ${owner}`}
          value={entered}
          onChange={change}
        />
      )}
      {numbers ? (
        <span className="w-12 text-right font-id text-xs text-base-content/70">
          {shareText(entered)}
        </span>
      ) : null}
    </label>
  )
}

/**
 * A map from each of a list to a value: the provider prefixes (text) or the quota reserve (a share
 * from 0 to 1, a slider that reads none at 0). An empty field, or a share of 0, removes the entry.
 *
 * @param control - the setting, how to save it, and which kind of map
 * @param control.numbers - whether the values are shares, not text
 * @returns the control
 */
function MapControl(
  control: ControlProps<'prefixes' | 'shares'> & { readonly numbers: boolean }
): ReactElement {
  const parsed = NameMapSchema.safeParse(control.setting.value)
  const saved: Readonly<Record<string, string | number>> = parsed.success ? parsed.data : {}
  const [fields, setFields] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(saved).map(([name, value]) => [name, String(value)]))
  )
  const names = [...new Set([...control.setting.input.options, ...Object.keys(fields)])]
  const value = Object.fromEntries(
    Object.entries(fields)
      .filter(([, entered]) => entered.trim() !== '' && (!control.numbers || Number(entered) > 0))
      .map(([name, entered]) => [name, control.numbers ? Number(entered) : entered])
  )
  return (
    <div className="flex flex-col gap-2">
      {names.map((owner) => (
        <MapRow
          key={owner}
          label={control.setting.label}
          owner={owner}
          entered={fields[owner] ?? ''}
          numbers={control.numbers}
          onEntered={(entered) => {
            setFields({ ...fields, [owner]: entered })
          }}
        />
      ))}
      <div>
        <SaveButton busy={control.busy} onSave={() => control.save(value)} />
      </div>
    </div>
  )
}

/**
 * The provider prefixes: a prefix per provider, none where empty.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function PrefixesControl(control: ControlProps<'prefixes'>): ReactElement {
  return <MapControl {...control} numbers={false} />
}

/**
 * The quota reserve: a share per login, none at 0.
 *
 * @param control - the setting and how to save it
 * @returns the control
 */
export function SharesControl(control: ControlProps<'shares'>): ReactElement {
  return <MapControl {...control} numbers />
}
