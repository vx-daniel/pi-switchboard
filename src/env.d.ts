/**
 * Typed environment variables read by the proxy, its pi extension, its scripts and its test config.
 *
 * @remarks
 * Declaring them allows dot-notation access under `noPropertyAccessFromIndexSignature`.
 *
 * @packageDocumentation
 */

declare namespace NodeJS {
  interface ProcessEnv {
    HOME?: string | undefined
    XDG_CONFIG_HOME?: string | undefined
    CUSTOM_DATA_DIR?: string | undefined
    /** https://no-color.org: any non-empty value turns the console's colors off. */
    NO_COLOR?: string | undefined
    /** pi's agent directory: the operator's pi, never the proxy's (#408). */
    PI_CODING_AGENT_DIR?: string | undefined
    /** The directory the proxy runs from (#408); `~/.pi-switchboard` when unset. */
    PI_SWITCHBOARD_AGENT_DIR?: string | undefined
    /** pi's prompt cache retention: `long` asks for the provider's long cache; read by the doctor. */
    PI_CACHE_RETENTION?: string | undefined
    PI_SWITCHBOARD_HOST?: string | undefined
    PI_SWITCHBOARD_PORT?: string | undefined
    PI_SWITCHBOARD_AUTH_TOKEN?: string | undefined
    PI_SWITCHBOARD_HOST_ORIGIN_GUARD?: string | undefined
    PI_SWITCHBOARD_REMOTE_IMAGES?: string | undefined
    PI_SWITCHBOARD_DOCS_UI?: string | undefined
    PI_SWITCHBOARD_RESPONSES_API?: string | undefined
    PI_SWITCHBOARD_STATS?: string | undefined
    PI_SWITCHBOARD_CONSOLE_LOG?: string | undefined
    /** Where `pi-switchboard tui` writes its log file (#389). Unset or empty: in the proxy's directory. */
    PI_SWITCHBOARD_CONSOLE_LOG_FILE?: string | undefined
    PI_SWITCHBOARD_MAX_BODY_SIZE?: string | undefined
    PI_SWITCHBOARD_UPSTREAM_TIMEOUT_MS?: string | undefined
    PI_SWITCHBOARD_DEFAULT_REASONING_EFFORT?: string | undefined
    PI_SWITCHBOARD_UNSUPPORTED_PARAMS?: string | undefined
    PI_SWITCHBOARD_LOG_LEVEL?: string | undefined
    PI_SWITCHBOARD_LOG_FORMAT?: string | undefined
    /** Opt-in: a file path the pi extension writes its logs to. Unset or empty: no log. */
    PI_SWITCHBOARD_EXTENSION_LOG_FILE?: string | undefined
    /** Admin UI owners (#428): comma-separated GitHub logins, always editors, set only here. */
    PI_SWITCHBOARD_ADMIN_OWNERS?: string | undefined
    /** A file holding the admin UI owners, as `PI_SWITCHBOARD_ADMIN_OWNERS` would (a Docker secret). */
    PI_SWITCHBOARD_ADMIN_OWNERS_FILE?: string | undefined
    /** `1` turns on the `live` test project (test/conformance); set by `pnpm run test:live`. */
    PI_SWITCHBOARD_LIVE_TESTS?: string | undefined
    /** `1` turns on the `binary` test project (test/binary); set by `pnpm run test:binary`. */
    PI_SWITCHBOARD_BINARY_TESTS?: string | undefined
    /** `1` turns on the `design` test project (test/design); set by `pnpm run test:design`. */
    PI_SWITCHBOARD_DESIGN_TESTS?: string | undefined
    /** test/design: a Chromium already installed, used instead of Playwright's own. */
    PI_SWITCHBOARD_DESIGN_CHROMIUM?: string | undefined
    /** scripts/record-fixtures.ts: the pi agent dir holding the login used for recording. */
    PI_SWITCHBOARD_RECORD_AGENT_DIR?: string | undefined
    /** scripts/record-fixtures.ts: where recordings are saved (default test/fixtures/recordings). */
    PI_SWITCHBOARD_RECORD_OUT_DIR?: string | undefined
    /** scripts/record-fixtures.ts: one origin all recorders forward to (default: each provider's). */
    PI_SWITCHBOARD_RECORD_UPSTREAM?: string | undefined
    /** Set by the package manager running a script; read by `scripts/gate.ts`. */
    npm_config_user_agent?: string | undefined
  }
}
