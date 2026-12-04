/**
 * Job keys (#403): the label a client sends in `X-Switchboard-Job` to have its model calls counted
 * under the job that made them, so the proxy's view of a job (the logins it used, its tokens and
 * cache tokens, its 429s and retries across logins) joins the client's own traces of it.
 *
 * @remarks
 * A key is plain text a log or a console can show as it is: a letter or digit, then letters,
 * digits and `._:/@#+=-`. That holds j5's job keys (`JOB#<team>#<entry point>#<item>#<version>`,
 * with a repository in front), and keeps a key apart from the stats' own rows (`(other)`). Longer
 * than a project label, since a version can be a commit hash.
 *
 * @packageDocumentation
 */

import * as z from 'zod'

/** The longest job key: a repository, j5's sort key and a commit hash, with room to spare. */
export const MAX_JOB_KEY_LENGTH = 256

/** What a job key may hold: a letter or digit, then letters, digits and `._:/@#+=-`. */
const JOB_KEY_PATTERN = /^[A-Za-z0-9][\w.:/@#+=-]*$/u

/** A job key, as a client sends it and as `GET /v1/switchboard/jobs/{job}/usage` names it. */
export const JobKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_JOB_KEY_LENGTH)
  .regex(
    JOB_KEY_PATTERN,
    'A job key starts with a letter or digit; then letters, digits and ._:/@#+=-'
  )
