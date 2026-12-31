/**
 * The tabs of a login's drawer (#442): its usage, its limits and reserve, its health with the Test
 * button (#431) and its cooldowns, and its routing: the label, the routing switch, the order arrows,
 * the models it serves and the aliases it is in. Each section is a panel. An editor's controls are
 * absent for a viewer.
 *
 * @packageDocumentation
 */

import {
  EndNowButton,
  LabelField,
  type LoginWrite,
  OrderArrows,
  PauseButtons,
  RoutingSwitch
} from '@proxy/admin/web/account-actions'
import { PAY_AS_YOU_GO, QuotaBars } from '@proxy/admin/web/accounts/quota'
import { testedText } from '@proxy/admin/web/accounts/table'
import { aliasText, draftOf } from '@proxy/admin/web/alias-draft'
import { type Account, type LoginTest, type Models } from '@proxy/admin/web/api'
import { compactDuration, dayTime, duration, hourMinute, percent } from '@proxy/admin/web/format'
import { Panel } from '@proxy/admin/web/kit'
import { type LoginAgainControls, LoginAgainSection } from '@proxy/admin/web/login-again'
import type { ReactElement } from 'react'

/** The drawer's tabs, in order. */
export const TABS = [
  { id: 'usage', label: 'Usage' },
  { id: 'limits', label: 'Limits & quotas' },
  { id: 'health', label: 'Health' },
  { id: 'routing', label: 'Routing' }
] as const
/** One tab's ID. */
export type TabId = (typeof TABS)[number]['id']

/** What a login's drawer is given. */
export interface DrawerView {
  readonly account: Account
  /** Its provider's logins, first called first. */
  readonly order: readonly string[]
  /** The models read, when it loaded. */
  readonly models: Models | undefined
  readonly now: number
  /** How an editor changes the login; absent for a viewer. */
  readonly write: ((write: LoginWrite) => void) | undefined
  readonly busy: boolean
  /** Tests the login; absent for a viewer (#431). */
  readonly onTest: ((login: string) => void) | undefined
  /** Whether this login's test is running. */
  readonly testing: boolean
  /** Why the last test of it was refused, if it was. */
  readonly testRefusal: string | undefined
  /** Logging the login in again (#484); absent for a viewer. */
  readonly loginAgain: LoginAgainControls | undefined
}

/**
 * A labelled fact in a panel: its name dim on the left, its value on the right.
 *
 * @param fact - what it is, and its value
 * @param fact.label - the fact's name
 * @param fact.children - its value
 * @returns the row
 */
function Fact(fact: {
  readonly label: string
  readonly children: ReactElement | string
}): ReactElement {
  return (
    <div className="flex justify-between gap-4 border-b border-line/50 py-2 text-sm last:border-b-0">
      <span className="text-base-content/60">{fact.label}</span>
      <span className="text-right">{fact.children}</span>
    </div>
  )
}

/**
 * Says what a login's traffic came to, from the requests in memory, with its quota windows.
 *
 * @param tab - the login and the time now
 * @param tab.account - the login
 * @param tab.now - the time now
 * @returns the usage tab
 */
function UsageTab(tab: { readonly account: Account; readonly now: number }): ReactElement {
  const { account, now } = tab
  const traffic = account.traffic
  const failure = traffic?.lastFailure
  return (
    <div className="flex flex-col gap-4">
      <Panel
        icon="activity"
        tone="green"
        title="Traffic through this login"
        sub="calls among the requests held in memory"
      >
        <Fact label="served / tried">
          {traffic === null || traffic === undefined
            ? 'no calls since the proxy started'
            : `${String(traffic.served)} / ${String(traffic.tried)}`}
        </Fact>
        <Fact label="last used">
          {traffic?.lastUsedAt === null || traffic?.lastUsedAt === undefined
            ? 'never'
            : `${dayTime(traffic.lastUsedAt)} · ${compactDuration(now - traffic.lastUsedAt)} ago`}
        </Fact>
        <Fact label="last failure">
          {failure === null || failure === undefined
            ? 'none'
            : `${failure.failure ?? 'failed'} · ${dayTime(failure.at)}`}
        </Fact>
      </Panel>
      <Panel
        icon="clock"
        tone="green"
        title="Quota windows"
        sub="the provider's own rolling windows, when it reports them"
      >
        <QuotaBars account={account} now={now} />
      </Panel>
    </div>
  )
}

/**
 * Says what reserve a login keeps, and whether it is below it now.
 *
 * @param tab - the login
 * @param tab.account - the login
 * @returns the limits tab
 */
function LimitsTab(tab: { readonly account: Account }): ReactElement {
  const { account } = tab
  const below = account.belowReserve
  return (
    <Panel
      icon="shield"
      tone="orange"
      title="Quota reserve"
      sub="applies to the next request · the share of each window kept free"
    >
      <Fact label="routing.reserve">
        {account.reserve === null || account.reserve === undefined
          ? 'none'
          : `${percent(account.reserve)} of each window kept free`}
      </Fact>
      <div className="mt-3 flex flex-col gap-2">
        {below === null ? (
          <p className="text-sm text-base-content/60">Not below its reserve.</p>
        ) : (
          <div role="alert" className="alert alert-warning alert-soft text-sm">
            {percent(below.left)} of {below.window} left, below its reserve of{' '}
            {percent(below.reserve)}: routing calls it last
          </div>
        )}
        {account.type === 'api_key' ? (
          <p className="text-sm text-base-content/60">
            {PAY_AS_YOU_GO}: there is no balance or dollar reserve to show.
          </p>
        ) : null}
      </div>
    </Panel>
  )
}

/**
 * Shows the cooldowns a login is under, each for its model or the whole login.
 *
 * @param props - the login
 * @returns the panel
 */
function CooldownsPanel(props: { readonly account: Account }): ReactElement {
  const { account } = props
  return (
    <Panel
      icon="zap"
      tone="orange"
      title="Cooldowns"
      sub="a cooldown ends on its own, or now with End now"
    >
      {account.cooldowns.length === 0 ? (
        <p className="text-sm text-base-content/60">No cooldown.</p>
      ) : (
        account.cooldowns.map((cooldown) => (
          <Fact
            key={`${cooldown.model ?? ''}-${String(cooldown.until)}`}
            label={cooldown.model ?? 'whole login'}
          >
            {`${cooldown.reason} · until ${hourMinute(cooldown.until)}`}
          </Fact>
        ))
      )}
    </Panel>
  )
}

/** The words a credential's status is shown as. */
const CREDENTIAL_WORDS: Readonly<Record<Account['credential']['status'], string>> = {
  working: 'working',
  failing: 'failing',
  unknown: 'not checked since the proxy started'
}

/**
 * Shows a login's credential health (#388, #484): whether it works, when it last did, its last
 * failure and why, and since when it fails.
 *
 * @param facts - the login's credential
 * @param facts.credential - its health
 * @returns the facts
 */
function CredentialFacts(facts: { readonly credential: Account['credential'] }): ReactElement {
  const { credential } = facts
  const failure = credential.lastFailure
  return (
    <div className="mb-3">
      <Fact label="credential">{CREDENTIAL_WORDS[credential.status]}</Fact>
      <Fact label="last ok">
        {credential.lastOk === null ? 'never since the proxy started' : dayTime(credential.lastOk)}
      </Fact>
      <Fact label="last failure">
        {failure === null ? 'none' : `${dayTime(failure.at)} · ${failure.reason}`}
      </Fact>
      {credential.failingSince === null ? null : (
        <Fact label="failing since">{dayTime(credential.failingSince)}</Fact>
      )}
    </div>
  )
}

/**
 * Shows a login's last test and, for an editor, the button that runs one (#431).
 *
 * @param tab - the login, and how to test it
 * @param tab.account - the login
 * @param tab.onTest - tests the login; absent for a viewer
 * @param tab.testing - whether its test is running
 * @param tab.testRefusal - why the last test was refused, if it was
 * @param tab.loginAgain - the controls that log the login in again; absent for a viewer
 * @returns the health tab
 */
function HealthTab(tab: {
  readonly account: Account
  readonly onTest: ((login: string) => void) | undefined
  readonly testing: boolean
  readonly testRefusal: string | undefined
  readonly loginAgain: LoginAgainControls | undefined
}): ReactElement {
  const { account, onTest, testing, testRefusal, loginAgain } = tab
  const last: LoginTest | null | undefined = account.lastTest
  const sub =
    account.type === 'oauth'
      ? 'OAuth — the token is stored by the daemon, never shown here'
      : 'API key — stored by the daemon, never shown here'
  return (
    <div className="flex flex-col gap-4">
      <Panel icon="shield" tone="teal" title="Credential health" sub={sub}>
        <div className="flex flex-col gap-3">
          <CredentialFacts credential={account.credential} />
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {last === null || last === undefined ? (
              <span className="text-base-content/60">not tested since the proxy started</span>
            ) : (
              <>
                <span className={`badge badge-sm ${last.ok ? 'badge-success' : 'badge-error'}`}>
                  {testedText(last)}
                </span>
                <span className="text-base-content/60">{duration(last.durationMs)}</span>
              </>
            )}
          </div>
          {onTest === undefined ? null : (
            <div>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={testing}
                onClick={() => {
                  onTest(account.provider)
                }}
              >
                Test
              </button>
            </div>
          )}
          {testRefusal === undefined ? null : (
            <div role="alert" className="alert alert-soft text-sm">
              {testRefusal}
            </div>
          )}
        </div>
      </Panel>
      <CooldownsPanel account={account} />
      {account.type === 'oauth' && loginAgain !== undefined ? (
        <LoginAgainSection login={account.provider} controls={loginAgain} />
      ) : null}
    </div>
  )
}

/**
 * The aliases a login is one of the targets of: a model or a family of its provider. A target
 * names the base provider (`anthropic/…`), which a `{provider}-N` login serves too, and a family
 * is `provider/family` (#469 review).
 *
 * @param models - the models read
 * @param base - the login's base provider
 * @returns each alias's name and what it points at
 */
function aliasesThrough(models: Models, base: string): { name: string; text: string }[] {
  return Object.entries(models.configured)
    .filter(([, target]) =>
      (draftOf(target)?.targets ?? []).some(
        (chained) =>
          (chained.kind === 'model' ? chained.model : chained.family).split('/')[0] === base
      )
    )
    .map(([name, target]) => ({ name, text: aliasText(target) }))
}

/**
 * The models a login serves, or a note that they have not loaded or that none is served. A model
 * is listed once, under its provider, whichever of the provider's logins serves it (#227).
 *
 * @param props - the models read and the login's provider
 * @param props.models - the models read, when it loaded
 * @param props.base - the provider the login belongs to (`anthropic` for `anthropic-2`)
 * @returns the list
 */
function ServedModels(props: {
  readonly models: Models | undefined
  readonly base: string
}): ReactElement {
  const { models, base } = props
  if (models === undefined) {
    return <p className="text-sm text-base-content/60">The models have not loaded.</p>
  }
  const served = models.models.filter((model) => model.provider === base)
  if (served.length === 0) {
    return <p className="text-sm text-base-content/60">No exposed model is served by this login.</p>
  }
  return (
    <ul className="flex flex-col gap-1 font-id text-xs">
      {served.map((model) => (
        <li key={model.id}>{model.id}</li>
      ))}
    </ul>
  )
}

/**
 * Shows a login's routing: its label and routing switch (for an editor), its order and the arrows
 * that move it, the models it serves and the aliases it is in.
 *
 * @param tab - the login and how to change it
 * @param tab.account - the login
 * @param tab.order - its provider's logins, first called first
 * @param tab.models - the models read, when it loaded
 * @param tab.write - how an editor changes it; absent for a viewer
 * @param tab.busy - whether a change is running
 * @returns the routing tab
 */
function RoutingTab(tab: {
  readonly account: Account
  readonly order: readonly string[]
  readonly models: Models | undefined
  readonly write: ((write: LoginWrite) => void) | undefined
  readonly busy: boolean
}): ReactElement {
  const { account, order, models, write, busy } = tab
  const aliases = models === undefined ? [] : aliasesThrough(models, account.base)
  const sub =
    order.length > 1
      ? `a request for a ${account.base} model tries these logins top to bottom`
      : `the only ${account.base} login · nothing to order`
  return (
    <div className="flex flex-col gap-4">
      <Panel
        icon="route"
        tone="green"
        title="How routing treats this login"
        sub="the settings the config keeps per login · changes apply to the next request"
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-base-content/60">Label</span>
            {write === undefined ? (
              <p className="text-sm">{account.label ?? 'no label'}</p>
            ) : (
              <LabelField account={account} write={write} busy={busy} />
            )}
          </div>
          {write === undefined ? (
            <p className="text-sm">
              {account.place?.disabled === true
                ? 'Off: routing never calls this login'
                : 'Routed through this login'}
            </p>
          ) : (
            <RoutingSwitch account={account} write={write} busy={busy} />
          )}
        </div>
      </Panel>
      <Panel icon="chart" tone="green" title={`Order within ${account.base}`} sub={sub}>
        <Fact label="order">
          <span className="flex items-center gap-2 font-id text-xs">
            {order
              .map((login) => (login === account.provider ? `${login} (this login)` : login))
              .join(' → ')}
            {write === undefined ? null : (
              <OrderArrows account={account} order={order} write={write} busy={busy} />
            )}
          </span>
        </Fact>
      </Panel>
      <Panel
        icon="layers"
        tone="green"
        title="Models on this login"
        sub="exposure is proxy-wide: the config has no per-login model list"
      >
        <ServedModels models={models} base={account.base} />
      </Panel>
      <Panel
        icon="route"
        tone="cyan"
        title="Targets this login is in"
        sub="configured aliases whose targets name this login's provider"
      >
        {aliases.length === 0 ? (
          <p className="text-sm text-base-content/60">No configured alias names this login.</p>
        ) : (
          <ul className="flex flex-col gap-1 font-id text-xs">
            {aliases.map((alias) => (
              <li key={alias.name}>
                {alias.name} → {alias.text}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}

/**
 * The body of the tab that is open.
 *
 * @param body - the tab, and the login's view
 * @param body.tab - the tab open
 * @param body.view - the login's view
 * @returns the tab's content
 */
export function DrawerTab(body: { readonly tab: TabId; readonly view: DrawerView }): ReactElement {
  const { tab, view } = body
  if (tab === 'usage') return <UsageTab account={view.account} now={view.now} />
  if (tab === 'limits') return <LimitsTab account={view.account} />
  if (tab === 'health') {
    return (
      <HealthTab
        account={view.account}
        onTest={view.onTest}
        testing={view.testing}
        testRefusal={view.testRefusal}
        loginAgain={view.loginAgain}
      />
    )
  }
  return (
    <RoutingTab
      account={view.account}
      order={view.order}
      models={view.models}
      write={view.write}
      busy={view.busy}
    />
  )
}

/**
 * The status actions in a drawer's header: end the login's cooldowns now, and pause it, for an
 * editor only.
 *
 * @param actions - the login and how to change it
 * @returns the buttons, or nothing for a viewer
 */
export function StatusActions(actions: {
  readonly account: Account
  readonly write: ((write: LoginWrite) => void) | undefined
  readonly busy: boolean
}): ReactElement | null {
  const { account, write, busy } = actions
  if (write === undefined) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      {account.cooldowns.length === 0 ? null : (
        <EndNowButton account={account} write={write} busy={busy} />
      )}
      <PauseButtons account={account} write={write} busy={busy} />
    </div>
  )
}
