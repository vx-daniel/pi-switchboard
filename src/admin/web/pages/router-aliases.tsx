/**
 * The Router page's aliases (#441): each alias the clients name, with its targets, the failures
 * that move a request to the next target, an editor's edit and delete, and its dry run. The
 * built-in `-latest` aliases are listed but not the config's to change.
 *
 * @packageDocumentation
 */

import type { AliasDraft } from '@proxy/admin/web/alias-draft'
import { aliasText, draftOf } from '@proxy/admin/web/alias-draft'
import { AliasEditor } from '@proxy/admin/web/alias-editor'
import type { Models } from '@proxy/admin/web/api'
import { AliasDryRunView } from '@proxy/admin/web/pages/router-dry-run'
import type { ReactElement } from 'react'

/** The alias being edited: its name, the name it had (absent for a new one), and its draft. */
export interface Editing {
  readonly name: string
  readonly previousName: string | undefined
  readonly draft: AliasDraft
}

/** What the aliases section is given. */
export interface AliasesView {
  readonly models: Models
  /** Whether the operator may change aliases. */
  readonly editor: boolean
  /** The alias being edited, or `null`. */
  readonly editing: Editing | null
  readonly onEditing: (editing: Editing | null) => void
  readonly busy: boolean
  readonly error: string | undefined
  readonly onSave: (name: string, previousName: string | undefined, draft: AliasDraft) => void
  readonly onDelete: (name: string) => void
}

/** What one alias card shows: the alias, what it points at, and whether it is exposed. */
interface CardOf {
  readonly name: string
  readonly target: unknown
  readonly builtIn: boolean
  readonly exposed: boolean
  readonly view: AliasesView
}

/**
 * Lists the failure classes an alias moves on from, in words, or that it never does.
 *
 * @param list - the badges' input
 * @param list.classes - the alias's `fallbackOn`
 * @returns the badges' row
 */
function FallbackBadges(list: { readonly classes: readonly string[] }): ReactElement {
  if (list.classes.length === 0) {
    return <span className="badge badge-ghost badge-sm">never falls back</span>
  }
  return (
    <>
      {list.classes.map((failure) => (
        <span key={failure} className="badge badge-outline badge-sm">
          moves on: {failure.replaceAll('_', ' ')}
        </span>
      ))}
    </>
  )
}

/**
 * Shows one alias: its targets, its fallback classes, its editor when it is being edited, and its
 * dry run.
 *
 * @param card - the alias and how to change it
 * @returns the card
 */
function AliasCard(card: CardOf): ReactElement {
  const { name, target, builtIn, exposed, view } = card
  const draft = draftOf(target)
  const editing = view.editing?.previousName === name
  return (
    <div className="card card-border bg-base-100" id={`alias-${name}`}>
      <div className="card-body gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-mono text-base font-semibold">{name}</h3>
          {builtIn ? <span className="badge badge-ghost badge-sm">built in</span> : null}
          {exposed ? null : <span className="badge badge-warning badge-sm">left out</span>}
          <span className="font-mono text-xs">{aliasText(target)}</span>
          <span className="flex-1" />
          <FallbackBadges classes={draft?.fallbackOn ?? []} />
          {view.editor && !builtIn && draft !== undefined ? (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                aria-expanded={editing}
                onClick={() => {
                  view.onEditing(editing ? null : { name, previousName: name, draft })
                }}
              >
                {editing ? 'Editing' : 'Edit'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => {
                  if (window.confirm(`Delete the alias ${name}? Requests naming it will fail.`)) {
                    view.onDelete(name)
                  }
                }}
              >
                Delete
              </button>
            </>
          ) : null}
        </div>
        {editing && draft !== undefined ? (
          <AliasEditor
            key={name}
            options={view.models.options}
            name={name}
            draft={draft}
            busy={view.busy}
            error={view.error}
            onSave={(saved, savedDraft) => {
              view.onSave(saved, name, savedDraft)
            }}
            onCancel={() => {
              view.onEditing(null)
            }}
          />
        ) : null}
        <AliasDryRunView name={name} />
      </div>
    </div>
  )
}

/**
 * Shows the aliases: a new one's editor when one is being made, then the configured aliases and
 * the built-in `-latest` ones, each with its dry run, and the diagnostics no alias card shows.
 *
 * @param view - the Models data, and what an editor changes
 * @returns the section
 */
export function AliasesSection(view: AliasesView): ReactElement {
  const { models, editing } = view
  const exposed = new Set(models.aliases.map((alias) => alias.id))
  const configured = Object.entries(models.configured)
  const builtIn = Object.entries(models.latest)
  const named = new Set([...configured, ...builtIn].map(([name]) => name))
  const firstModel = models.options.models[0]?.id
  const cards: readonly CardOf[] = [
    ...configured.map(([name, target]) => ({
      name,
      target,
      builtIn: false,
      exposed: exposed.has(name),
      view
    })),
    ...builtIn.map(([name, target]) => ({
      name,
      target,
      builtIn: true,
      exposed: exposed.has(name),
      view
    }))
  ]
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        Aliases
        {view.editor && editing === null && firstModel !== undefined ? (
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => {
              view.onEditing({
                name: '',
                previousName: undefined,
                draft: {
                  targets: [{ kind: 'model', model: firstModel, effort: null }],
                  fallbackOn: []
                }
              })
            }}
          >
            + New alias
          </button>
        ) : null}
      </h2>
      {editing !== null && editing.previousName === undefined ? (
        <AliasEditor
          key="new"
          options={models.options}
          name={editing.name}
          draft={editing.draft}
          busy={view.busy}
          error={view.error}
          onSave={(name, draft) => {
            view.onSave(name, undefined, draft)
          }}
          onCancel={() => {
            view.onEditing(null)
          }}
        />
      ) : null}
      {cards.length === 0 ? <p className="text-base-content/60">No aliases.</p> : null}
      {cards.map((card) => (
        <AliasCard key={card.name} {...card} />
      ))}
      {models.aliasDiagnostics
        .filter((diagnostic) => diagnostic.alias === undefined || !named.has(diagnostic.alias))
        .map((diagnostic) => (
          <div key={diagnostic.message} role="alert" className="alert alert-soft text-sm">
            {diagnostic.message}
          </div>
        ))}
    </section>
  )
}
