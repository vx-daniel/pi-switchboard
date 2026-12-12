/**
 * The Router page's aliases (#441): each alias the clients name, as a panel with its targets in
 * order, the failures that move a request to the next target, the logins each target tries (from
 * its dry run), an editor's edit and delete, and the new-alias panel. The built-in `-latest` aliases
 * are listed but not the config's to change.
 *
 * @packageDocumentation
 */

import type { AliasDraft, DraftTarget } from '@proxy/admin/web/alias-draft'
import { aliasText, draftOf } from '@proxy/admin/web/alias-draft'
import { AliasEditor } from '@proxy/admin/web/alias-editor'
import type { Models } from '@proxy/admin/web/api'
import { Icon } from '@proxy/admin/web/icons'
import { Chip, Panel, Pill } from '@proxy/admin/web/kit'
import { Failure } from '@proxy/admin/web/loaded'
import { DryRunNotes, type DryRunTarget, TargetLogins } from '@proxy/admin/web/pages/router-dry-run'
import { useAliasDryRun } from '@proxy/admin/web/queries'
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

/** What one alias panel shows: the alias, what it points at, and whether it is exposed. */
interface CardOf {
  readonly name: string
  readonly target: unknown
  readonly builtIn: boolean
  readonly exposed: boolean
  readonly editor: boolean
  readonly onDelete: (name: string) => void
  readonly view: AliasesView
}

/**
 * Lists the failure classes an alias moves on from, in words, or that it never does.
 *
 * @param list - the tags' input
 * @param list.classes - the alias's `fallbackOn`
 * @returns the tags
 */
function FallbackTags(list: { readonly classes: readonly string[] }): ReactElement {
  if (list.classes.length === 0) {
    return <span className="badge badge-ghost badge-sm">never falls back</span>
  }
  return (
    <>
      {list.classes.map((failure) => (
        <span key={failure} className="badge badge-sm border-line bg-raise">
          {failure.replaceAll('_', ' ')}
        </span>
      ))}
    </>
  )
}

/**
 * The line under an alias's title: how many targets it has, and the failures it falls back on.
 *
 * @param line - the alias's targets and fallback classes
 * @param line.count - how many targets
 * @param line.fallbackOn - the failure classes
 * @returns the line
 */
function AliasSub(line: {
  readonly count: number
  readonly fallbackOn: readonly string[]
}): ReactElement {
  return (
    <>
      {line.count === 1 ? '1 target' : `${String(line.count)} targets`} · falls back on{' '}
      <FallbackTags classes={line.fallbackOn} />
    </>
  )
}

/**
 * Describes one target of an alias: its model or family, its pin, its effort, and what a family
 * resolves to now.
 *
 * @param head - the target, its place and what it resolves to
 * @param head.index - its place in the chain, from 0
 * @param head.target - the target, as the config holds it
 * @param head.resolves - the model a family resolves to, from the dry run, if it has been read
 * @returns the line
 */
function TargetHead(head: {
  readonly index: number
  readonly target: DraftTarget
  readonly resolves: string | undefined
}): ReactElement {
  const { index, target, resolves } = head
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="font-id text-xs text-base-content/60">{String(index + 1)}</span>
      {target.kind === 'model' ? (
        <span className="font-id">{target.model}</span>
      ) : (
        <>
          <span className="font-id">{target.family}</span>
          <span className="badge badge-sm border-line bg-raise">
            {target.pin === null ? 'newest' : `pinned to ${target.pin}`}
          </span>
        </>
      )}
      <span className="badge badge-ghost badge-sm">
        {target.effort === null ? 'effort from request' : `effort ${target.effort}`}
      </span>
      {target.kind === 'family' && resolves !== undefined ? (
        <span className="badge badge-ghost badge-sm">resolves to {resolves}</span>
      ) : null}
    </div>
  )
}

/**
 * One target of an alias: its line, and the logins it tries under it.
 *
 * @param block - the target, its place and its dry run
 * @param block.index - its place in the chain, from 0
 * @param block.target - the target, as the config holds it
 * @param block.run - the target as the dry run judges it, if it has been read
 * @returns the target
 */
function TargetBlock(block: {
  readonly index: number
  readonly target: DraftTarget
  readonly run: DryRunTarget | undefined
}): ReactElement {
  const { run } = block
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <TargetHead index={block.index} target={block.target} resolves={run?.model} />
      {run === undefined || run.rows.length === 0 ? null : <TargetLogins rows={run.rows} />}
    </div>
  )
}

/**
 * Shows one alias: its targets and the logins each tries, its editor when it is being edited, and
 * its dry run's notes.
 *
 * @param card - the alias and how to change it
 * @returns the panel
 */
function AliasCard(card: CardOf): ReactElement {
  const { name, target, builtIn, exposed, editor, onDelete, view } = card
  const draft = draftOf(target)
  const editing = view.editing?.previousName === name
  const dryRun = useAliasDryRun(name)
  const run = dryRun.data
  return (
    <Panel
      icon="route"
      tone="violet"
      title={<Chip text={name} copy={false} />}
      sub={
        draft === undefined ? undefined : (
          <AliasSub count={draft.targets.length} fallbackOn={draft.fallbackOn} />
        )
      }
      actions={
        <>
          {builtIn ? <Pill kind="mute">built in</Pill> : null}
          {exposed ? null : <Pill kind="warn">left out</Pill>}
          {editor && !builtIn && draft !== undefined ? (
            <>
              <button
                type="button"
                className={`btn btn-sm ${editing ? 'btn-primary' : ''}`}
                aria-expanded={editing}
                onClick={() => {
                  view.onEditing(editing ? null : { name, previousName: name, draft })
                }}
              >
                <Icon name="pencil" className="size-3.5" />
                {editing ? 'Editing' : 'Edit'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-error btn-soft"
                onClick={() => {
                  if (window.confirm(`Delete the alias ${name}? Requests naming it will fail.`)) {
                    onDelete(name)
                  }
                }}
              >
                Delete
              </button>
            </>
          ) : null}
        </>
      }
    >
      {dryRun.isError ? <Failure error={dryRun.error} /> : null}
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
      {draft === undefined ? (
        <p className="text-sm">{aliasText(target)}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {draft.targets.map((draftTarget, index) => (
            <TargetBlock
              key={`${String(index)}-${draftTarget.kind}`}
              index={index}
              target={draftTarget}
              run={run?.targets.find((position) => position.position === index)}
            />
          ))}
        </div>
      )}
      {run === undefined ? null : <DryRunNotes run={run} />}
    </Panel>
  )
}

/**
 * The panel for a new alias: its editor while one is being made, and the button that starts it.
 *
 * @param view - the Models data, and what an editor changes
 * @returns the panel
 */
function NewAliasPanel(
  view: Pick<AliasesView, 'models' | 'editing' | 'onEditing' | 'busy' | 'error' | 'onSave'>
): ReactElement {
  const { models, editing } = view
  const firstModel = models.options.models[0]?.id
  return (
    <Panel
      icon="plus"
      tone="violet"
      title="New alias"
      sub="letters, digits and . _ : - · starts with a target you can change after"
      actions={
        editing === null && firstModel !== undefined ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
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
        ) : undefined
      }
    >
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
    </Panel>
  )
}

/**
 * Shows the aliases: each configured alias and each built-in `-latest` one as a panel, the
 * diagnostics no alias panel shows, and (for an editor) the new-alias panel.
 *
 * @param view - the Models data, and what an editor changes
 * @returns the panels
 */
export function AliasesSection(view: AliasesView): ReactElement {
  const { models } = view
  const exposed = new Set(models.aliases.map((alias) => alias.id))
  const configured = Object.entries(models.configured)
  const builtIn = Object.entries(models.latest)
  const named = new Set([...configured, ...builtIn].map(([name]) => name))
  const cards: readonly CardOf[] = [
    ...configured.map(([name, target]) => ({
      name,
      target,
      builtIn: false,
      exposed: exposed.has(name),
      editor: view.editor,
      onDelete: view.onDelete,
      view
    })),
    ...builtIn.map(([name, target]) => ({
      name,
      target,
      builtIn: true,
      exposed: exposed.has(name),
      editor: view.editor,
      onDelete: view.onDelete,
      view
    }))
  ]
  return (
    <>
      {cards.length === 0 ? (
        <Panel icon="route" tone="violet" title="Aliases">
          <p className="text-sm text-base-content/60">No aliases.</p>
        </Panel>
      ) : null}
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
      {view.editor ? <NewAliasPanel {...view} /> : null}
    </>
  )
}
