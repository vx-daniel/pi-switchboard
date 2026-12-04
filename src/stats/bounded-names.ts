/**
 * Bounds the names a client chose before the stats keep them: a rejected request's model name,
 * a project (#366) and a job (#403).
 *
 * @remarks
 * Each of these is text a client sends, so the recorder caps how many distinct names a minute adds;
 * the rest are filed under one name, so a client can't add rows without limit.
 *
 * @packageDocumentation
 */

/** How {@link boundedNames} bounds a name a client chose. */
export interface NameBounds {
  /** The longest name kept; a longer one is cut. */
  readonly maxLength: number
  /** Distinct names kept per minute. */
  readonly perMinute: number
  /** What names past {@link NameBounds.perMinute} are filed under. */
  readonly other: string
}

/**
 * Bounds what a name the client chose puts on disk. A name is cut to its longest, and past the
 * distinct names a minute keeps the rest are filed under one.
 *
 * @param bounds - the longest name, the distinct names a minute, and the name for the rest
 * @returns a function from a minute and a name to the name to store
 */
export function boundedNames(bounds: NameBounds): (minute: number, name: string) => string {
  let current = { minute: Number.NaN, names: new Set<string>() }
  return (minute, sent) => {
    if (minute !== current.minute) current = { minute, names: new Set() }
    const name = sent.slice(0, bounds.maxLength)
    if (current.names.has(name)) return name
    if (current.names.size >= bounds.perMinute) return bounds.other
    current.names.add(name)
    return name
  }
}
