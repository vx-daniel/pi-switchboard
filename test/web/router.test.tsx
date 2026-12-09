import { focusManager } from '@tanstack/react-query'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { login, MINUTE_MS } from './accounts-drawer'
import { EDITOR, renderApp, stubApi, VIEWER, writesTo } from './harness'

/**
 * One exposed model, as the API lists it.
 *
 * @param id - its public ID
 * @param provider - its provider
 * @returns the model
 */
const model = (id: string, provider: string): Record<string, unknown> => ({
  id,
  provider,
  reasoning_efforts: ['low', 'high'],
  context_window: 200_000,
  input: ['text', 'image'],
  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }
})

/** What the alias editor offers. */
const OPTIONS = {
  models: [
    { id: 'anthropic/claude-opus-5-5', efforts: ['low', 'high'] },
    { id: 'openai-codex/gpt-6-sol', efforts: ['medium'] }
  ],
  families: [
    {
      family: 'anthropic/claude-opus',
      members: ['anthropic/claude-opus-5-5', 'anthropic/claude-opus-5'],
      newest: 'anthropic/claude-opus-5-5'
    }
  ],
  failures: ['rate_limit', 'timeout']
}

/** The Router page's data. */
const MODELS = {
  models: [model('claude-opus-5-5', 'anthropic'), model('gpt-6-sol', 'openai-codex')],
  aliases: [model('quick', 'anthropic')],
  configured: {
    quick: 'anthropic/claude-haiku-5-5',
    coding: {
      targets: [
        { family: 'anthropic/claude-opus', pin: 'anthropic/claude-opus-5' },
        'openai-codex/gpt-6-sol'
      ],
      fallbackOn: ['rate_limit']
    }
  },
  latest: { 'opus-latest': { family: 'anthropic/claude-opus' } },
  aliasDiagnostics: [],
  available: 5,
  modelsJsonError: null,
  logins: {
    allowLogin: false,
    howTo: 'run the console',
    command: 'pi-switchboard tui',
    failing: [],
    providersDown: []
  },
  options: OPTIONS
}

/** The dry run of `quick`: groq is paused, groq-2 is below its reserve, groq-3 is called. */
const QUICK_DRY_RUN = {
  alias: 'quick',
  next: { model: 'anthropic/claude-haiku-5-5', login: 'groq-3' },
  targets: [
    {
      position: 0,
      model: 'anthropic/claude-haiku-5-5',
      reasoningEffort: null,
      rows: [
        {
          model: 'anthropic/claude-haiku-5-5',
          login: 'groq',
          eligible: false,
          reason: 'paused',
          until: Math.ceil((Date.now() + 15 * MINUTE_MS) / 1000)
        },
        {
          model: 'anthropic/claude-haiku-5-5',
          login: 'groq-2',
          eligible: false,
          reason: 'quota',
          until: null
        },
        {
          model: 'anthropic/claude-haiku-5-5',
          login: 'groq-3',
          eligible: true,
          reason: null,
          until: null
        }
      ]
    }
  ],
  leftOut: []
}

/**
 * Finds an alias's card by its name.
 *
 * @param name - the alias
 * @returns the card
 */
async function cardOf(name: string): Promise<HTMLElement> {
  const card = (await screen.findByRole('heading', { name })).closest('.card')
  if (!(card instanceof HTMLElement)) throw new Error(`the ${name} card should be shown`)
  return card
}

describe('the Router page', () => {
  // Catches an alias shown without what it points at (a family in a chain among them), a
  // left-out alias shown as reachable, the exposed count wrong, or a viewer offered edits.
  test('lists the aliases, the models and what each alias points at', async () => {
    stubApi({ '/session': VIEWER, '/models': MODELS })

    renderApp('#/router')

    expect(await screen.findByText('claude-opus-5-5')).toBeTruthy()
    expect(screen.getByText('2 of 5 available')).toBeTruthy()
    expect(screen.getAllByText('200K')).toHaveLength(2)
    const quick = await cardOf('quick')
    expect(within(quick).getByText('anthropic/claude-haiku-5-5')).toBeTruthy()
    const coding = await cardOf('coding')
    expect(within(coding).getByText('anthropic/claude-opus')).toBeTruthy()
    expect(within(coding).getByText('pinned to anthropic/claude-opus-5')).toBeTruthy()
    expect(within(coding).getByText('openai-codex/gpt-6-sol')).toBeTruthy()
    expect(within(coding).getByText('rate limit')).toBeTruthy()
    expect(within(await cardOf('opus-latest')).getByText('newest')).toBeTruthy()
    expect(screen.getAllByText('left out')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: '+ New alias' })).toBeNull()
  })

  // Catches a model's price missing from the catalogue, the Models tab's content lost in the move.
  test('keeps the model catalogue, with each model’s price per million tokens', async () => {
    stubApi({ '/session': VIEWER, '/models': MODELS })

    renderApp('#/router')

    expect(await screen.findByText('Price per M in / out')).toBeTruthy()
    expect(screen.getAllByText('$3.00 / $15.00')).toHaveLength(2)
  })

  // Catches an old `#/models` bookmark opening the first page instead of the page it became.
  test('an old #/models bookmark opens the Router page', async () => {
    stubApi({ '/session': VIEWER, '/models': MODELS })

    renderApp('#/models')

    expect(await screen.findByRole('heading', { name: 'quick' })).toBeTruthy()
  })

  // Catches a hash naming an object's built-in member (`#/constructor`) taken for a renamed page,
  // which rendered no page and blanked the whole UI: it opens the Overview (#470 review).
  test('a hash naming a built-in object member opens the Overview', async () => {
    stubApi({ '/session': VIEWER })

    renderApp('#/constructor')

    expect(await screen.findByRole('heading', { name: 'Overview', level: 1 })).toBeTruthy()
  })

  // Catches an editor's alias sent without its name or effort, or a built-in `-latest` alias
  // offered for editing: only the configured ones are the config's to change.
  test('an editor adds an alias', async () => {
    const calls = stubApi({ '/session': EDITOR, '/models': MODELS, '/aliases/fast': MODELS })
    renderApp('#/router')

    fireEvent.click(await screen.findByRole('button', { name: '+ New alias' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Alias name' }), {
      target: { value: 'fast' }
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Target 1 effort' }), {
      target: { value: 'high' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/aliases/fast')).toEqual([
        {
          targets: [{ model: 'anthropic/claude-opus-5-5', reasoningEffort: 'high' }],
          fallbackOn: []
        }
      ])
    })
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2)
  })

  // Catches a family target sent as a model, its pin lost, a second target added with no model,
  // or the chain's fallback classes left out.
  test('an editor builds a chain that follows a family', async () => {
    const calls = stubApi({ '/session': EDITOR, '/models': MODELS, '/aliases/opus': MODELS })
    renderApp('#/router')

    fireEvent.click(await screen.findByRole('button', { name: '+ New alias' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Alias name' }), {
      target: { value: 'opus' }
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Target 1 kind' }), {
      target: { value: 'family' }
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Target 1 pin' }), {
      target: { value: 'anthropic/claude-opus-5' }
    })
    fireEvent.click(screen.getByRole('button', { name: '+ Add a target' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Target 2 model' }), {
      target: { value: 'openai-codex/gpt-6-sol' }
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'timeout' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/aliases/opus')).toEqual([
        {
          targets: [
            { family: 'anthropic/claude-opus', pin: 'anthropic/claude-opus-5' },
            { model: 'openai-codex/gpt-6-sol' }
          ],
          fallbackOn: ['timeout']
        }
      ])
    })
  })

  // Catches an edit that loses a family target's pin or the chain's fallback classes, or a rename
  // sent without the name it had, which would leave the old alias behind.
  test('an editor renames an alias, keeping its chain', async () => {
    const calls = stubApi({ '/session': EDITOR, '/models': MODELS, '/aliases/builder': MODELS })
    renderApp('#/router')

    const coding = await cardOf('coding')
    fireEvent.click(within(coding).getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Alias name' }), {
      target: { value: 'builder' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/aliases/builder')).toEqual([
        {
          targets: [
            { family: 'anthropic/claude-opus', pin: 'anthropic/claude-opus-5' },
            { model: 'openai-codex/gpt-6-sol' }
          ],
          fallbackOn: ['rate_limit'],
          previousName: 'coding'
        }
      ])
    })
  })

  // Catches a dry run that shows a paused or reserve-held login as eligible, one that calls the
  // wrong login next, or one that drops the reason a login is passed over.
  test('shows each login of an alias’s dry run as eligible or with why it is skipped', async () => {
    stubApi({
      '/session': VIEWER,
      '/models': MODELS,
      '/aliases/quick/dry-run': QUICK_DRY_RUN
    })

    renderApp('#/router')

    const quick = await cardOf('quick')
    expect(await within(quick).findByText('eligible')).toBeTruthy()
    expect(within(quick).getByText(/paused by an operator until \d\d:\d\d/u)).toBeTruthy()
    expect(within(quick).getByText('below its reserve')).toBeTruthy()
    expect(within(quick).getAllByText('groq-3')).toHaveLength(2)
    expect(within(quick).getByText(/Calls no provider/u)).toBeTruthy()
  })

  // Catches every read of the logins reading every dry run again, the heaviest poll in the console:
  // only a change that moves routing (here a cooldown) reads them again (#470 review).
  test('reads the dry runs again only when the logins change in a way routing sees', async () => {
    const groq = login('groq', {
      traffic: { served: 1, tried: 1, lastUsedAt: null, lastFailure: null }
    })
    const calls = stubApi({
      '/session': VIEWER,
      '/models': MODELS,
      '/accounts': [groq],
      '/aliases/quick/dry-run': QUICK_DRY_RUN
    })
    const dryRuns = (): number => calls.filter((call) => call.path.endsWith('/dry-run')).length
    const accountReads = (): number =>
      calls.filter((call) => call.path.endsWith('/accounts')).length
    /** Makes the page read the logins again, as returning to its tab does. */
    const refocus = (): void => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    }

    renderApp('#/router')
    await within(await cardOf('quick')).findByText('eligible')
    const before = dryRuns()

    // Traffic moves nothing in routing: the logins are read again, the dry run is not.
    groq['traffic'] = { served: 2, tried: 2, lastUsedAt: null, lastFailure: null }
    const reads = accountReads()
    refocus()
    await waitFor(() => {
      expect(accountReads()).toBeGreaterThan(reads)
    })
    expect(dryRuns()).toBe(before)

    // A cooldown does: the dry run is read again.
    groq['cooldowns'] = [{ reason: 'rate_limit', until: Date.now() + MINUTE_MS }]
    refocus()
    await waitFor(() => {
      expect(dryRuns()).toBeGreaterThan(before)
    })

    // So does a login moved in its provider's order by another editor.
    const afterCooldown = dryRuns()
    groq['place'] = { position: 2, count: 2, first: false, disabled: false }
    refocus()
    await waitFor(() => {
      expect(dryRuns()).toBeGreaterThan(afterCooldown)
    })
    focusManager.setFocused(undefined)
  })

  // Catches a target the exposure leaves out shown as a login a request could reach.
  test('says why a configured target is left out, in its alias’s dry run', async () => {
    stubApi({
      '/session': VIEWER,
      '/models': MODELS,
      '/aliases/coding/dry-run': {
        alias: 'coding',
        next: null,
        targets: [],
        leftOut: ['coding: a target is not exposed']
      }
    })

    renderApp('#/router')

    const coding = await cardOf('coding')
    expect(await within(coding).findByText('coding: a target is not exposed')).toBeTruthy()
    expect(within(coding).getByText('No target is exposed: a request would fail.')).toBeTruthy()
  })

  // Catches a cooldown shown without its end, a viewer offered "End now", or an end that asks the
  // proxy for another login's cooldowns.
  test('an editor ends a login’s cooldown now, and a viewer cannot', async () => {
    const accounts = [
      login('groq', { cooldowns: [{ reason: 'paused', until: Date.now() + 15 * MINUTE_MS }] })
    ]
    const calls = stubApi({
      '/session': EDITOR,
      '/models': MODELS,
      '/accounts': accounts,
      '/cooldowns?provider=groq': { ended: [{ provider: 'groq' }] }
    })
    renderApp('#/router')

    expect(await screen.findByText(/paused by an operator until \d\d:\d\d/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'End now' }))

    await waitFor(() => {
      expect(writesTo(calls, 'DELETE', '/cooldowns?provider=groq')).toEqual([null])
    })
  })

  // Catches a viewer offered the write that ends a cooldown the server would refuse.
  test('a viewer sees a cooldown without the End now button', async () => {
    stubApi({
      '/session': VIEWER,
      '/models': MODELS,
      '/accounts': [
        login('groq', { cooldowns: [{ reason: 'paused', until: Date.now() + MINUTE_MS }] })
      ]
    })
    renderApp('#/router')

    expect(await screen.findByText(/paused by an operator until \d\d:\d\d/u)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'End now' })).toBeNull()
  })
})
