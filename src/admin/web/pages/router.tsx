/**
 * The Router page (#441), which replaces the Models page: each alias with its targets in order,
 * its fallback classes and its dry run (what a request naming it would do now, login by login);
 * the active cooldowns, which an editor ends now; and the model catalogue with price and efforts.
 * An editor adds, edits, renames and deletes the configured aliases here, as the console's Models
 * view does; each save is used by the next request.
 *
 * @packageDocumentation
 */

import { useLoginWrites } from '@proxy/admin/web/account-actions'
import { type AliasDraft, draftBody } from '@proxy/admin/web/alias-draft'
import { type Account, ApiError, type Models, ModelsSchema, sendApi } from '@proxy/admin/web/api'
import { Icon } from '@proxy/admin/web/icons'
import { Loaded } from '@proxy/admin/web/loaded'
import { type Editing, AliasesSection } from '@proxy/admin/web/pages/router-aliases'
import { CooldownsCard } from '@proxy/admin/web/pages/router-cooldowns'
import { ModelsCatalogue } from '@proxy/admin/web/pages/router-models'
import { DRY_RUN_KEY, useAccounts, useModels } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useEffect, useState } from 'react'

/** A write to the aliases: a save, or a delete. */
type AliasWrite =
  | {
      readonly kind: 'save'
      readonly name: string
      readonly previousName: string | undefined
      readonly draft: AliasDraft
    }
  | { readonly kind: 'delete'; readonly name: string }

/**
 * Sends a write to the aliases.
 *
 * @param write - a save or a delete
 * @returns the Models data after it
 */
function sendAlias(write: AliasWrite): Promise<Models> {
  const path = `/aliases/${encodeURIComponent(write.name)}`
  return write.kind === 'save'
    ? sendApi(
        { method: 'PUT', path, body: draftBody(write.draft, write.previousName) },
        ModelsSchema
      )
    : sendApi({ method: 'DELETE', path }, ModelsSchema)
}

/**
 * Sums up what in the logins moves a dry run: each login's cooldowns (reason, model, end), its
 * place in its provider's order (another editor may move it, #470 review), whether it is below its
 * reserve, and whether it is disabled. Quota percentages and traffic that move nothing in routing
 * are left out, so a read of the logins that changes only those reads no dry run again.
 *
 * @param accounts - the logins, or `undefined` before the first read
 * @returns a string that changes exactly when one of those does
 */
function routingStateOf(accounts: readonly Account[] | undefined): string {
  return JSON.stringify(
    (accounts ?? []).map((account) => [
      account.provider,
      account.cooldowns.map((cooldown) => [cooldown.reason, cooldown.model, cooldown.until]),
      account.belowReserve !== null,
      account.place?.disabled === true,
      account.place?.position
    ])
  )
}

/**
 * The Router page.
 *
 * @param page - who is signed in, as every page is given it
 * @returns the page
 */
export function RouterPage(page: PageView): ReactElement {
  const queryClient = useQueryClient()
  const [editing, setEditing] = useState<Editing | null>(null)
  const models = useModels()
  const accounts = useAccounts()
  const logins = useLoginWrites()
  const aliasWrites = useMutation({
    mutationFn: sendAlias,
    onSuccess: (next) => {
      queryClient.setQueryData(['models'], next)
      setEditing(null)
      void queryClient.invalidateQueries({ queryKey: DRY_RUN_KEY })
    }
  })
  // A cooldown that starts or ends, a login that falls below its reserve or is disabled moves what
  // a request would do: the dry runs are read again when one of those changes, not on every read
  // of the logins (#470 review).
  const routingState = routingStateOf(accounts.data)
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: DRY_RUN_KEY })
  }, [routingState, queryClient])
  return (
    <Loaded query={models}>
      {(data) => (
        <>
          <p role="note" className="flex items-start gap-2 text-[13px] text-base-content/70">
            <Icon name="info" className="mt-0.5 size-4 shrink-0" />
            <span>
              Aliases are the names clients send. Each target is tried in order; inside a target a
              request moves between the provider&apos;s logins on the failures routing names. A dry
              run calls no provider.
            </span>
          </p>
          {data.modelsJsonError === null ? null : (
            <div role="alert" className="alert alert-warning alert-soft">
              models.json: {data.modelsJsonError}
            </div>
          )}
          <CooldownsCard
            accounts={accounts.data ?? []}
            editor={page.editor}
            write={logins.mutate}
            busy={logins.isPending}
          />
          <AliasesSection
            models={data}
            editor={page.editor}
            editing={editing}
            onEditing={(next) => {
              aliasWrites.reset()
              setEditing(next)
            }}
            busy={aliasWrites.isPending}
            error={aliasWrites.error instanceof ApiError ? aliasWrites.error.message : undefined}
            onSave={(name, previousName, draft) => {
              aliasWrites.mutate({ kind: 'save', name, previousName, draft })
            }}
            onDelete={(name) => {
              aliasWrites.mutate({ kind: 'delete', name })
            }}
          />
          <ModelsCatalogue models={data} />
          <div className="flex items-center justify-end gap-3">
            <span className="text-[12.5px] text-base-content/60">no providers contacted</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                void queryClient.invalidateQueries({ queryKey: DRY_RUN_KEY })
              }}
            >
              <Icon name="zap" className="size-3.5" />
              Re-run dry run
            </button>
          </div>
        </>
      )}
    </Loaded>
  )
}
