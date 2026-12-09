/**
 * A promise a test settles by hand, standing in for work it holds open (pi's token exchange, a
 * catalog refresh).
 *
 * @packageDocumentation
 */

/** A promise the test settles by hand. */
export interface Deferred {
  readonly promise: Promise<void>
  readonly resolve: () => void
  readonly reject: (error: Error) => void
}

/**
 * Makes a promise the test settles by hand.
 *
 * @returns the promise and its settlers
 */
export function deferred(): Deferred {
  let settle: Pick<Deferred, 'resolve' | 'reject'> = {
    resolve: () => undefined,
    reject: () => undefined
  }
  // The executor form: Promise.withResolvers is ES2024, and the project's lib is ES2023.
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })
  return { promise, ...settle }
}
