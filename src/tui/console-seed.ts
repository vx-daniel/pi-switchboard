/**
 * The console's seeding of the shared credential store (#401): the operator's confirmed move of
 * this proxy's `auth.json` logins into it (constitution principle III), on `m`.
 *
 * @remarks
 * It lists what will move and what it leaves because the store knows the name, asks to confirm,
 * moves, and says how each login ended. Then, for logins left in both places (a name the store
 * holds or the pool logged out, a copy whose removal failed), it offers to remove them from
 * `auth.json` only, as a second confirmed step: with the store on, nothing else reaches the file.
 * Nothing moves or goes without a confirmation, and it never runs at startup or from
 * configuration.
 *
 * @packageDocumentation
 */

import { recordConsoleChange } from '@proxy/activity/trail'
import { openFileLogins, type SeedFile } from '@proxy/pi/credential-store/file-logins'
import {
  compareLeftovers,
  type Leftovers,
  planSeed,
  type RemovalOutcome,
  removeFromFile,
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
/** The answer that removes the listed logins from `auth.json`. */
export const REMOVE = 'Remove them from auth.json'
/** The answer that leaves everything where it is. */
const CANCEL = 'Cancel'
/** The answer that keeps the listed logins in `auth.json`. */
const KEEP = 'Keep them'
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

/** What `m` did: each move, and each removal from `auth.json`. */
export interface SeedReport {
  readonly moved: readonly SeedOutcome[]
  readonly removed: readonly RemovalOutcome[]
}

/** Nothing done. */
const NOTHING: SeedReport = { moved: [], removed: [] }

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
 * Says which logins stay in `auth.json` because the store knows their names.
 *
 * @param plan - what seeding would do
 * @returns the sentence, or an empty string for none
 */
function leftSentence(plan: SeedPlan): string {
  const held =
    plan.held.length === 0
      ? ''
      : ` Left, as the store already holds the name (it may be another account): ${plan.held.join(', ')}.`
  const loggedOut =
    plan.loggedOut.length === 0
      ? ''
      : ` Left, as the pool logged the name out (sign in again instead): ${plan.loggedOut.join(', ')}.`
  return `${held}${loggedOut}`
}

/**
 * Writes the question that lists what will move and what stays.
 *
 * @param plan - what seeding would do
 * @param target - the store, its table and pool
 * @returns the question
 */
function moveQuestion(plan: SeedPlan, target: SeedTarget): string {
  return (
    `Move ${String(plan.move.length)} logins from auth.json into the shared credential store (table ${target.table}, pool ${target.pool}): ${plan.move.join(', ')}? ` +
    `Each is removed from auth.json once the store has it, and does not come back if the store is turned off.${leftSentence(plan)}`
  )
}

/** How each move's outcome is told, after the login's name. */
const MOVE_TEXT: Readonly<Record<SeedOutcome['result'], string>> = {
  'moved': 'moved',
  'moved-kept-file': 'in the store, but still in auth.json',
  'held': 'the store came to hold the name first; left in auth.json',
  'logged-out': 'the pool logged the name out; left in auth.json, sign in again instead',
  'gone': 'no longer in auth.json',
  'failed': 'not moved; still in auth.json'
}

/** How each removal's outcome is told, after the login's name. */
const REMOVAL_TEXT: Readonly<Record<RemovalOutcome['result'], string>> = {
  removed: "removed from auth.json; the store's copy stands",
  kept: "kept: the store doesn't know the name any more, so this may be its only copy",
  failed: 'not removed'
}

/**
 * Says how one login ended.
 *
 * @typeParam Outcome - a move's outcome, or a removal's
 * @param outcome - how it ended
 * @param text - each result's words
 * @returns one line
 */
function outcomeLine<Outcome extends SeedOutcome | RemovalOutcome>(
  outcome: Outcome,
  text: Readonly<Record<Outcome['result'], string>>
): string {
  const reason = 'reason' in outcome ? ` (${outcome.reason})` : ''
  const result: Outcome['result'] = outcome.result
  return `${outcome.login}: ${text[result]}${reason}`
}

/**
 * Moves the plan's logins, once the operator confirms them.
 *
 * @param screens - where it asks and tells
 * @param target - the store
 * @param file - the proxy's `auth.json`
 * @param plan - what will move
 * @returns how each move ended; none when nothing moved
 */
async function confirmMove(
  screens: SeedScreens,
  target: SeedTarget,
  file: SeedFile,
  plan: SeedPlan
): Promise<readonly SeedOutcome[]> {
  if (plan.move.length === 0) return []
  if ((await screens.select(moveQuestion(plan, target), [MOVE, CANCEL])) !== MOVE) return []
  const moved = await seedStore(file, target.store, plan.move)
  await notice(screens, moved.map((outcome) => outcomeLine(outcome, MOVE_TEXT)).join('\n'))
  return moved
}

/**
 * Writes the removal question, listing apart the copies that match the store's credential and
 * those that don't, so the operator sees which ones need a second look.
 *
 * @param leftovers - the logins left in both places, sorted
 * @returns the question
 */
function removalQuestion(leftovers: Leftovers): string {
  const { same, different, loggedOut } = leftovers
  const count = same.length + different.length + loggedOut.length
  /**
   * Says one group's sentence, or nothing for an empty group.
   *
   * @param logins - the group
   * @param lead - what the group is
   * @param tail - what to do about it, if anything
   * @returns the sentence
   */
  const sentence = (logins: readonly string[], lead: string, tail = ''): string =>
    logins.length === 0 ? '' : ` ${lead}: ${logins.join(', ')}.${tail}`
  return (
    `Remove ${String(count)} logins from auth.json, keeping the store's records of them? ` +
    `With the store on, these copies are never served.${sentence(
      same,
      "The same credential as the store's, so nothing is lost"
    )}${sentence(
      different,
      "Not the store's credential (another account, or an older copy of the same one)",
      ' For another account, sign it in again under another name first.'
    )}${sentence(loggedOut, 'Logged out across the pool', ' To use one again, sign in again.')}`
  )
}

/**
 * Offers to remove from `auth.json` the logins left in both places, once the operator confirms.
 *
 * @param screens - where it asks and tells
 * @param target - the store
 * @param file - the proxy's `auth.json`
 * @param left - those logins
 * @returns how each removal ended; none when nothing was removed
 */
async function confirmRemoval(
  screens: SeedScreens,
  target: SeedTarget,
  file: SeedFile,
  left: readonly string[]
): Promise<readonly RemovalOutcome[]> {
  if (left.length === 0) return []
  let leftovers: Leftovers
  try {
    leftovers = await compareLeftovers(file, target.store, left)
  } catch (error) {
    await notice(screens, `Couldn't compare auth.json with the store: ${errorMessage(error)}`)
    return []
  }
  if ((await screens.select(removalQuestion(leftovers), [REMOVE, KEEP])) !== REMOVE) return []
  const removed = await removeFromFile(file, target.store, left)
  await notice(screens, removed.map((outcome) => outcomeLine(outcome, REMOVAL_TEXT)).join('\n'))
  return removed
}

/** The move outcomes that leave a login in both places. */
const LEFT_IN_BOTH: ReadonlySet<SeedOutcome['result']> = new Set([
  'moved-kept-file',
  'held',
  'logged-out'
])

/**
 * Lists what seeding would move, asks to confirm, moves, then offers to remove from `auth.json`
 * the logins left in both places; says how each ended.
 *
 * @param screens - where it asks and tells
 * @param target - the shared store, or `undefined` when it is off
 * @param file - the proxy's `auth.json`
 * @returns what it did
 */
export async function runSeed(
  screens: SeedScreens,
  target: SeedTarget | undefined,
  file: SeedFile
): Promise<SeedReport> {
  if (target === undefined) {
    await notice(
      screens,
      'The shared credential store is off, so there is nothing to move: turn it on with credentialStore in proxy-config.json.'
    )
    return NOTHING
  }
  let plan: SeedPlan
  try {
    plan = await planSeed(file, target.store)
  } catch (error) {
    await notice(screens, `Couldn't compare auth.json with the store: ${errorMessage(error)}`)
    return NOTHING
  }
  const moved = await confirmMove(screens, target, file, plan)
  const left = [
    ...plan.held,
    ...plan.loggedOut,
    ...moved.filter(({ result }) => LEFT_IN_BOTH.has(result)).map(({ login }) => login)
  ]
  if (plan.move.length === 0 && left.length === 0) {
    await notice(screens, 'auth.json holds no logins.')
    return NOTHING
  }
  return { moved, removed: await confirmRemoval(screens, target, file, left) }
}

/** The seeding results that changed something; the rest left the login where it was. */
const SEED_DONE: ReadonlySet<string> = new Set(['moved', 'moved-kept-file', 'removed'])

/**
 * Records one login's seeding step (#434): its move into the store (`login.seed`) or the removal
 * of its copy from `auth.json` (`login.seed.remove`). A step that changed nothing records its
 * result as why it was not done.
 *
 * @param action - which step
 * @param outcome - how it ended
 */
function recordSeedStep(action: string, outcome: SeedOutcome | RemovalOutcome): void {
  recordConsoleChange(
    SEED_DONE.has(outcome.result)
      ? { action, target: outcome.login, after: outcome.result }
      : { action, target: outcome.login, refused: outcome.result }
  )
}

/**
 * Records a seeding's steps: each login's move, then each removal from `auth.json`.
 *
 * @param report - what the seeding did
 */
function recordSeed(report: SeedReport): void {
  for (const outcome of report.moved) recordSeedStep('login.seed', outcome)
  for (const outcome of report.removed) recordSeedStep('login.seed.remove', outcome)
}

/**
 * The console's `m`: seeding, on the console's own selector, then a redraw.
 *
 * @param context - the console
 */
export async function openSeed(context: ConsoleContext): Promise<void> {
  const screens: SeedScreens = { select: (title, labels) => pickLabel(context.tui, title, labels) }
  const report = await runSeed(screens, getSharedStore(), await openFileLogins())
  recordSeed(report)
  const changed = [...report.moved, ...report.removed]
  for (const outcome of changed) credentialChanged(context.state, outcome.login)
  if (changed.length > 0) await context.refresh()
}
