/**
 * The Connect page (#446): the base URL a client calls, the model and alias IDs it may name, the
 * settings for Zed, Cursor, the OpenAI SDK and pi, and how a login reaches a remote proxy. It never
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
import { Loaded } from '@proxy/admin/web/loaded'
import { useModels, useStatus } from '@proxy/admin/web/queries'
import { type ReactElement, type ReactNode, useState } from 'react'

/** What a copy button shows after it was pressed. */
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
 * A button that copies text, and says whether it did.
 *
 * @param copy - what to copy, and the name the button is given to assistive technology
 * @param copy.text - the text
 * @param copy.label - what the text is, for the button's name
 * @returns the button
 */
function CopyButton(copy: { readonly text: string; readonly label: string }): ReactElement {
  const [note, setNote] = useState<CopyNote>('idle')
  const labels: Record<CopyNote, string> = { idle: 'Copy', copied: 'Copied', failed: 'Copy failed' }
  return (
    <button
      type="button"
      className="btn btn-ghost btn-xs"
      aria-label={`Copy ${copy.label}`}
      onClick={() => {
        void copyText(copy.text).then(setNote)
      }}
    >
      <Icon name="copy" className="size-3.5" />
      {labels[note]}
    </button>
  )
}

/**
 * A card with a title, a line about it, and its content.
 *
 * @param card - the card
 * @param card.title - the heading
 * @param card.summary - the line under the heading
 * @param card.children - the content
 * @returns the card
 */
function Card(card: {
  readonly title: string
  readonly summary: string
  readonly children: ReactNode
}): ReactElement {
  return (
    <section className="card bg-base-200 flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{card.title}</h2>
        <p className="text-base-content/70 text-sm">{card.summary}</p>
      </div>
      {card.children}
    </section>
  )
}

/**
 * A snippet with a copy button over it.
 *
 * @param snippet - the snippet
 * @param snippet.code - its text
 * @param snippet.label - what it is, for the copy button's name
 * @returns the code block
 */
function Snippet(snippet: { readonly code: string; readonly label: string }): ReactElement {
  return (
    <div className="flex flex-col items-end gap-1">
      <CopyButton text={snippet.code} label={snippet.label} />
      <pre className="rounded-box bg-base-300 w-full overflow-x-auto p-3 font-mono text-xs">
        {snippet.code}
      </pre>
    </div>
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
 * Shows the Connect page once its status and models have loaded.
 *
 * @param view - the status and the models
 * @param view.status - the proxy's status
 * @param view.models - the exposed models and aliases
 * @returns the page
 */
function ConnectView(view: { readonly status: Status; readonly models: Models }): ReactElement {
  const { status, models } = view
  const base = baseUrlOf(status.address, window.location.hostname)
  const tokenRequired = status.proxyAuth === 'token'
  const ids = [...models.models, ...models.aliases].map(connectModelOf)
  const idList = ids.map((model) => model.id)
  const firstId = idList[0] ?? 'your-model-id'
  const tokenNote = tokenRequired
    ? `Set ${TOKEN_VARIABLE} to your proxy token. The token is never shown here; make or change it from Settings, under Proxy auth.`
    : 'Proxy auth is off, so the snippets use a placeholder key.'

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <Card
        title="Base URL"
        summary="Where clients send requests: the API listener's address, with /v1. The proxy knows no public address for its API, so on another host or behind a reverse proxy use that address instead."
      >
        <div className="flex flex-wrap items-center gap-2">
          <code className="font-mono text-sm break-all">{base}</code>
          <CopyButton text={base} label="base URL" />
          <span className={tokenRequired ? 'badge badge-warning' : 'badge badge-ghost'}>
            {tokenRequired ? 'Proxy token required' : 'No token: proxy auth is off'}
          </span>
        </div>
        {window.location.protocol === 'https:' ? (
          <p role="note" className="text-sm text-warning">
            This page is served over https, but the API listener speaks plain http on its own port:
            a client outside this machine usually reaches it through your reverse proxy, at the
            address that proxy serves, not the one above.
          </p>
        ) : null}
      </Card>

      <Card
        title="Model and alias IDs"
        summary="Send one of these as the model name. Aliases route to the models they name."
      >
        {idList.length === 0 ? (
          <p className="text-sm">No models are exposed. See the Router and Logins pages.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {idList.map((modelId) => (
              <li key={modelId} className="flex items-center gap-1">
                <code className="badge badge-outline font-mono h-auto whitespace-nowrap py-2">
                  {modelId}
                </code>
                <CopyButton text={modelId} label={modelId} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        title="Zed"
        summary={`Paste into Zed's settings.json on the machine that runs Zed, under language_models. Zed reads the key from ${ZED_KEY_VARIABLE} or from its keychain (Settings → LLM Providers). ${tokenNote}`}
      >
        <Snippet code={zedSnippet(base, ids)} label="Zed settings" />
      </Card>

      <Card
        title="Cursor"
        summary="Cursor has no settings file for this: its Models settings hold the key and the base URL."
      >
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {cursorSteps(base, idList, tokenRequired).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p className="text-warning text-sm">
          Cursor sends its requests from its own servers, so this proxy must be reachable from the
          internet. An address on this machine or the LAN will not work with Cursor.
        </p>
      </Card>

      <Card
        title="OpenAI SDK (Python)"
        summary={`base_url and api_key on the OpenAI client. ${tokenNote}`}
      >
        <Snippet code={openaiPythonSnippet(base, firstId, tokenRequired)} label="Python snippet" />
      </Card>

      <Card
        title="OpenAI SDK (JavaScript)"
        summary={`baseURL and apiKey on the OpenAI client. ${tokenNote}`}
      >
        <Snippet code={openaiJsSnippet(base, firstId, tokenRequired)} label="JavaScript snippet" />
      </Card>

      <Card
        title="pi"
        summary="A models.json provider entry for the proxy, in the pi that runs outside the proxy. Not in the proxy's own agent directory: it would call itself."
      >
        <Snippet code={piModelsSnippet(base, idList, tokenRequired)} label="pi models.json entry" />
      </Card>

      <Card
        title="Logins on a remote proxy"
        summary="A proxy on another machine serves the logins of the shared credential store, not its own auth.json. Sign in from any proxy on the pool: run pi-switchboard tui there, then n. A proxy moves its own logins into the store from its console, with m."
      >
        <p className="text-sm">
          See docs/shared-credentials.md (Signing in, Moving your logins in) and docs/logins.md.
        </p>
      </Card>
    </div>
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
