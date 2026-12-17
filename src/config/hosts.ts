/**
 * What a bind address says about who can reach the proxy: loopback or not, and the risk of
 * proxy auth being off there (#188).
 *
 * @packageDocumentation
 */

/** An IPv4 address in `127.0.0.0/8`, written out in full. */
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/

/**
 * Checks whether a bind address only accepts connections from this machine.
 *
 * @param host - The bind address.
 * @returns Whether `host` is `localhost`, `::1` or an address in `127.0.0.0/8`; a name that only
 *   starts with `127.` (`127.evil.example`) is not, since it can resolve anywhere.
 */
export function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || LOOPBACK_IPV4.test(host)
}

/**
 * Says who can use the proxy while proxy auth is off (#188): every warning about auth off words it
 * the same way. On loopback, other programs on this machine, and web pages open in a browser
 * (DNS rebinding, cross-origin posts) unless the host/origin guard is on; beyond loopback, anyone
 * on the network, whom the guard does not stop.
 *
 * @param host - The bind address.
 * @param hostOriginGuard - Whether the host/origin guard is on.
 * @returns The risk, as a clause with no capital or final stop.
 */
export function authOffRisk(host: string, hostOriginGuard: boolean): string {
  if (isLoopbackHost(host)) {
    return hostOriginGuard
      ? 'any program on this machine can use your provider logins through it (the host/origin guard keeps web pages out)'
      : 'any program on this machine, and any web page open in a browser on it, can use your provider logins through it'
  }
  return hostOriginGuard
    ? 'anyone who can reach it on the network can use your provider logins (the host/origin guard keeps web pages out, not them)'
    : 'anyone who can reach it on the network, and any web page open in a browser on this machine, can use your provider logins'
}
