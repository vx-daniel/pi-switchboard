/**
 * The Connect page (#446): the base URL a client calls, the model and alias IDs it may name, the
 * settings for Zed, Cursor, the OpenAI SDK and pi, and how a login reaches the proxy. It never
 * shows the proxy token: a snippet names the variable the operator sets.
 *
 * @packageDocumentation
 */

import type { Exposed, Models, Status } from '@proxy/admin/web/api'
import {
  baseUrlOf,
  type ConnectModel,
  cursorSteps,
  openaiJsSnippet,
  openaiPythonSnippet,
  piModelsSnippet,
  TOKEN_VARIABLE,
  ZED_KEY_VARIABLE,
  zedSnippet
} from '@proxy/admin/web/connect-snippets'
import { Icon } from '@proxy/admin/web/icons'
import { Chip, CopyButton, Hint, Panel } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { useModels, useSettings, useStatus } from '@proxy/admin/web/queries'
import type { ReactElement, ReactNode } from 'react'

/** What the login command names until the proxy's directory is read. */
const UNKNOWN_AGENT_DIR = "<the proxy's directory>"

/**
 * Reads the directory a file's path names: everything before its last `/` or Windows `\`.
 *
 * @param path - the file's path
 * @returns the directory, or `''` for a file at the root or a bare name, which name none
 */
function directoryOf(path: string): string {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return separator > 0 ? path.slice(0, separator) : ''
}

/** A character a POSIX shell reads as itself in a word; any other needs quoting. */
const SHELL_PLAIN = /^[\w@%+=:,./-]+$/u

/**
 * Quotes a path for a POSIX shell when it holds a space or a character the shell would read,
 * such as a macOS or Windows home with a space in it.
 *
 * @param path - the path
 * @returns the path as is, or in single quotes with any single quote in it escaped
 */
function shellWord(path: string): string {
  return SHELL_PLAIN.test(path) ? path : `'${path.replaceAll("'", String.raw`'\''`)}'`
}

/**
 * Lists each way a login reaches the proxy: where it is made, the command, and what follows.
 *
 * @param agentDir - the proxy's directory, as the command names it
 * @returns the ways, in order
 */
function loginWays(agentDir: string): readonly {
  readonly where: string
  readonly command: string
  readonly note: string
}[] {
  return [
    {
      where: "On the proxy's machine",
      command: `PI_CODING_AGENT_DIR=${agentDir} pi auth login <provider>`,
      note: 'In a POSIX shell (on Windows, Git Bash or WSL): pi, pointed at the proxy’s directory for one command (pi 1.5.1 and later). The proxy serves the login after it restarts.'
    },
    {
      where: "In the proxy's console",
      command: 'pi-switchboard tui',
      note: 'Accounts, then n. A login made in the console is served at once.'
    },
    {
      where: 'In Docker',
      command: 'docker exec -it <container> pi auth login <provider>',
      note: "The image points pi at the proxy's directory, in the login volume. Restart the container after, so the proxy serves the login."
    }
  ]
}

/**
 * A code block: mono text on the panel's inset, scrolling sideways when a line is long.
 *
 * @param block - the code
 * @param block.code - its text
 * @returns the block
 */
function CodeBlock(block: { readonly code: string }): ReactElement {
  return (
    <pre className="max-h-72 overflow-auto rounded-field border border-line bg-base-200 p-3 font-mono text-xs leading-relaxed">
      {block.code}
    </pre>
  )
}

/**
 * A client's card: its name, a line about it and Copy on the head, then its snippet.
 *
 * @param card - the card
 * @param card.title - the client's name
 * @param card.sub - the line under the name
 * @param card.code - the snippet
 * @param card.label - what the snippet is, for the copy button's name
 * @param card.children - a note under the snippet, if any
 * @returns the card
 */
function ClientCard(card: {
  readonly title: string
  readonly sub: string
  readonly code: string
  readonly label: string
  readonly children?: ReactNode
}): ReactElement {
  return (
    <Panel
      icon="link"
      tone="blue"
      title={card.title}
      sub={card.sub}
      actions={<CopyButton text={card.code} label={card.label} />}
    >
      <CodeBlock code={card.code} />
      {card.children}
    </Panel>
  )
}

/**
 * Turns an exposed model or alias into what the snippets take.
 *
 * @param exposed - the model, as the models API lists it
 * @returns the model for the snippets
 */
function connectModelOf(exposed: Exposed): ConnectModel {
  return {
    id: exposed.id,
    contextWindow: exposed.context_window,
    maxOutputTokens: exposed.max_output_tokens,
    images: exposed.input.includes('image')
  }
}

/**
 * The Base URL panel: the URL clients call, with Copy, and what proxy auth asks of them.
 *
 * @param panel - the URL and the auth state
 * @param panel.base - the base URL
 * @param panel.tokenRequired - whether proxy auth is on
 * @returns the panel
 */
function BaseUrlPanel(panel: {
  readonly base: string
  readonly tokenRequired: boolean
}): ReactElement {
  return (
    <Panel
      icon="link"
      tone="blue"
      title="Base URL"
      sub={`OpenAI-compatible · proxy auth ${panel.tokenRequired ? 'required' : 'off'}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <code className="font-mono text-sm break-all">{panel.base}</code>
        <CopyButton text={panel.base} label="base URL" />
      </div>
      <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-base-content/60">
        <Icon name="shield" className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {panel.tokenRequired
            ? `Every request must carry the proxy token; the snippets read it from ${TOKEN_VARIABLE}. This page never shows the token: make or change it from Settings, under Proxy auth.`
            : 'Proxy auth is off: the API listener takes requests without a token, and the snippets use a placeholder key. Turn it on in Settings before you open the port to other machines.'}
        </span>
      </p>
      {window.location.protocol === 'https:' ? (
        <p role="note" className="mt-2 text-[12.5px] text-warning">
          This page is served over https, but the API listener speaks plain http on its own port: a
          client outside this machine usually reaches it through your reverse proxy, at the address
          that proxy serves, not the one above.
        </p>
      ) : null}
      <Hint>
        The API listener&apos;s address, with /v1. The proxy knows no public address for its API, so
        on another host or behind a reverse proxy use that address instead.
      </Hint>
    </Panel>
  )
}

/**
 * The Model & alias IDs panel: every ID a client may send, each a chip that copies.
 *
 * @param panel - the IDs
 * @param panel.ids - the aliases, then the models
 * @returns the panel
 */
function IdsPanel(panel: { readonly ids: readonly string[] }): ReactElement {
  return (
    <Panel
      icon="tag"
      tone="blue"
      title="Model & alias IDs"
      sub="send these as the model name; an alias routes to the models it names"
    >
      {panel.ids.length === 0 ? (
        <p className="text-[12.5px] text-base-content/60">
          No models are exposed. See the Router and Accounts pages.
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {panel.ids.map((modelId) => (
            <li key={modelId} className="min-w-0">
              <Chip text={modelId} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

/**
 * The client cards, two per row: Zed, Cursor, the OpenAI SDK in Python and JavaScript, and pi.
 *
 * @param cards - what the snippets are written for
 * @param cards.base - the base URL
 * @param cards.models - the aliases and models, for the snippets
 * @param cards.tokenRequired - whether proxy auth is on
 * @returns the grid of cards
 */
function ClientCards(cards: {
  readonly base: string
  readonly models: readonly ConnectModel[]
  readonly tokenRequired: boolean
}): ReactElement {
  const { base, models, tokenRequired } = cards
  const ids = models.map((model) => model.id)
  const firstId = ids[0] ?? 'your-model-id'
  const tokenNote = tokenRequired
    ? `Set ${TOKEN_VARIABLE} to your proxy token.`
    : 'Proxy auth is off, so the snippet uses a placeholder key.'
  const steps = cursorSteps(base, ids, tokenRequired)
    .map((step, index) => `${index + 1}. ${step}`)
    .join('\n')
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <ClientCard
        title="Zed"
        sub={`Zed's settings.json, under language_models. Zed reads the key from ${ZED_KEY_VARIABLE} or its keychain. ${tokenNote}`}
        code={zedSnippet(base, models)}
        label="Zed settings"
      />
      <ClientCard
        title="Cursor"
        sub="No settings file: Cursor's Models settings hold the key and the base URL."
        code={steps}
        label="Cursor steps"
      >
        <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-warning">
          <Icon name="alert" className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Cursor sends its requests from its own servers, so this proxy must be reachable from the
            internet. An address on this machine or the LAN will not work with Cursor.
          </span>
        </p>
      </ClientCard>
      <ClientCard
        title="OpenAI SDK (Python)"
        sub={`base_url and api_key on the OpenAI client. ${tokenNote}`}
        code={openaiPythonSnippet(base, firstId, tokenRequired)}
        label="Python snippet"
      />
      <ClientCard
        title="OpenAI SDK (JavaScript)"
        sub={`baseURL and apiKey on the OpenAI client. ${tokenNote}`}
        code={openaiJsSnippet(base, firstId, tokenRequired)}
        label="JavaScript snippet"
      />
      <ClientCard
        title="pi"
        sub="A models.json provider entry, in the pi that runs outside the proxy. Not in the proxy's own directory: it would call itself."
        code={piModelsSnippet(base, ids, tokenRequired)}
        label="pi models.json entry"
      />
    </div>
  )
}

/**
 * The Logins panel: how a login reaches the proxy, which is never through this page. The command
 * names the proxy's own directory: the one its config file is in, since `proxy-config.json`
 * always sits directly in it (`switchboardAgentDir`, docs/configuration.md "Where the files
 * are"), once the settings are read.
 *
 * @returns the panel
 */
function LoginsPanel(): ReactElement {
  const settings = useSettings()
  const configDir = directoryOf(settings.data?.path ?? '')
  // A config file at the root (or a bare name) leaves no directory to name: the placeholder
  // says so rather than a command that points pi at nothing.
  const agentDir = configDir === '' ? UNKNOWN_AGENT_DIR : shellWord(configDir)
  return (
    <Panel
      icon="key"
      tone="blue"
      title="Logins"
      sub="A login is added in a terminal on the proxy's machine, never here: this page cannot see, add or change a credential."
    >
      <ul className="flex flex-col divide-y divide-line">
        {loginWays(agentDir).map((way) => (
          <li
            key={way.where}
            className="grid gap-2 py-3 first:pt-0 last:pb-0 md:grid-cols-[180px_minmax(0,1fr)]"
          >
            <h3 className="text-[13px] font-semibold">{way.where}</h3>
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <CodeBlock code={way.command} />
                </div>
                <CopyButton text={way.command} label={`${way.where} command`} />
              </div>
              <p className="text-[12.5px] text-base-content/60">{way.note}</p>
            </div>
          </li>
        ))}
      </ul>
      <Hint>
        A proxy on another machine can serve the logins of the shared credential store instead: sign
        in once on any proxy of the pool, with pi-switchboard tui, then n. See
        docs/shared-credentials.md and docs/logins.md.
      </Hint>
    </Panel>
  )
}

/**
 * Shows the Connect page once its status and models have loaded.
 *
 * @param view - the status and the models
 * @param view.status - the proxy's status
 * @param view.models - the exposed models and aliases
 * @returns the page's blocks
 */
function ConnectView(view: { readonly status: Status; readonly models: Models }): ReactElement {
  const { status, models } = view
  const base = baseUrlOf(status.address, window.location.hostname)
  const tokenRequired = status.proxyAuth === 'token'
  const exposed = [...models.aliases, ...models.models].map(connectModelOf)
  return (
    <>
      <BaseUrlPanel base={base} tokenRequired={tokenRequired} />
      <IdsPanel ids={exposed.map((model) => model.id)} />
      <ClientCards base={base} models={exposed} tokenRequired={tokenRequired} />
      <LoginsPanel />
    </>
  )
}

/**
 * The Connect page: the status and the models, each read once.
 *
 * @returns the page
 */
export function ConnectPage(): ReactElement {
  const status = useStatus()
  const models = useModels()
  return (
    <Loaded query={status}>
      {(current) => (
        <Loaded query={models}>{(list) => <ConnectView status={current} models={list} />}</Loaded>
      )}
    </Loaded>
  )
}
