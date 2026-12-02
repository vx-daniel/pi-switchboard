/**
 * The console's seeding of the shared credential store (#401): the operator's confirmed move of
 * this proxy's `auth.json` logins into it (constitution principle III), on `m`.
 *
 * @remarks
 * It lists what will move and what it leaves because the store already holds the name, asks to
 * confirm, moves, and says how each login ended. Nothing moves without that confirmation, and it
 * never runs at startup or from configuration.
 *
 * @packageDocumentation
 */

import { openFileLogins, type SeedFile } from '@proxy/pi/credential-store/file-logins'
import {
  planSeed,
  type SeedOutcome,
  type SeedPlan,
  seedStore
} from '@proxy/pi/credential-store/seed'
import type { SharedCredentialStore } from '@proxy/pi/credential-store/shared-store'
import { getSharedStore } from '@proxy/pi/registry'
import type { ConsoleContext } from '@proxy/tui/console'
import { pickLabel } from '@proxy/tui/dialogs'
import { credentialChanged } from '@proxy/tui/status-refresh'
import { errorMessage } from '@proxy/utils/guards'

/** The answer that moves the listed logins. */
export const MOVE = 'Move them'
/** The answer that leaves everything where it is. */
const CANCEL = 'Cancel'
/** The answer that closes a notice. */
const OK = 'OK'

/** Where seeding asks and tells: the console's selector, or a test's. */
export interface SeedScreens {
  /**
   * Asks a question and waits for an answer.
   *
   * @param title - the question
   * @param labels - the answers
   * @returns the chosen answer, or `undefined` when cancelled
   */
  select(title: string, labels: readonly string[]): Promise<string | undefined>
}

/** The shared store seeding moves into, with where it keeps its logins. */
export interface SeedTarget {
  readonly store: SharedCredentialStore
  readonly table: string
  readonly pool: string
}

/**
 * Shows a notice and waits for it to be closed.
 *
 * @param screens - where it shows
 * @param message - what it says
 */
async function notice(screens: SeedScreens, message: string): Promise<void> {
  await screens.select(message, [OK])
}

/**
 * Says which logins are left in `auth.json` because the store holds their names, and why.
 *
 * @param held - those logins
 * @returns the sentence, or an empty string for none
 */
function heldSentence(held: readonly string[]): string {
  if (held.length === 0) return ''
  return ` Left in auth.json, as the store already holds the name (it may be another account; sign in again, or log out of one): ${held.join(', ')}.`
}

/**
 * Writes the question that lists what will move and what stays.
 *
 * @param plan - what seeding would do
 * @param place - the store's table and pool
 * @param place.table - the table
 * @param place.pool - the pool
 * @returns the question
 */
function question(
  plan: SeedPlan,
  place: { readonly table: string; readonly pool: string }
): string {
  return (
    `Move ${String(plan.move.length)} logins from auth.json into the shared credential store (table ${place.table}, pool ${place.pool}): ${plan.move.join(', ')}? ` +
    `Each is removed from auth.json once the store has it, and does not come back if the store is turned off.${heldSentence(
      plan.held
    )}`
  )
}

/** How each outcome is told, after the login's name. */
const OUTCOME_TEXT: Readonly<Record<SeedOutcome['result'], string>> = {
  'moved': 'moved',
  'moved-kept-file': 'in the store, but still in auth.json; remove it there',
  'held': 'the store came to hold the name first; left in auth.json',
  'gone': 'no longer in auth.json',
  'failed': 'not moved; still in auth.json'
}

/**
 * Says how one login's move ended.
 *
 * @param outcome - how it ended
 * @returns one line
 */
function outcomeLine(outcome: SeedOutcome): string {
  const reason = 'reason' in outcome ? ` (${outcome.reason})` : ''
  return `${outcome.login}: ${OUTCOME_TEXT[outcome.result]}${reason}`
}

/**
 * Lists what seeding would move, asks to confirm, moves, and says how each login ended.
 *
 * @param screens - where it asks and tells
 * @param target - the shared store, or `undefined` when it is off
 * @param file - the proxy's `auth.json`
 * @returns how each login ended; none when nothing moved
 */
export async function runSeed(
  screens: SeedScreens,
  target: SeedTarget | undefined,
  file: SeedFile
): Promise<readonly SeedOutcome[]> {
  if (target === undefined) {
    await notice(
      screens,
      'The shared credential store is off, so there is nothing to move: turn it on with credentialStore in proxy-config.json.'
    )
    return []
  }
  let plan: SeedPlan
  try {
    plan = await planSeed(file, target.store)
  } catch (error) {
    await notice(screens, `Couldn't compare auth.json with the store: ${errorMessage(error)}`)
    return []
  }
  if (plan.move.length === 0) {
    const none = plan.held.length === 0 ? 'auth.json holds no logins to move.' : 'Nothing to move.'
    await notice(screens, `${none}${heldSentence(plan.held)}`)
    return []
  }
  if ((await screens.select(question(plan, target), [MOVE, CANCEL])) !== MOVE) return []
  const outcomes = await seedStore(file, target.store, plan.move)
  await notice(screens, outcomes.map(outcomeLine).join('\n'))
  return outcomes
}

/**
 * The console's `m`: seeding, on the console's own selector, then a redraw.
 *
 * @param context - the console
 */
export async function openSeed(context: ConsoleContext): Promise<void> {
  const screens: SeedScreens = { select: (title, labels) => pickLabel(context.tui, title, labels) }
  const outcomes = await runSeed(screens, getSharedStore(), await openFileLogins())
  for (const outcome of outcomes) credentialChanged(context.state, outcome.login)
  if (outcomes.length > 0) await context.refresh()
}
