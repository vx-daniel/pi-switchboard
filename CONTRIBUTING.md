# Contributing

## Dev Workflow

The toolchain is [Vite+](https://viteplus.dev) (`vp`); all config lives in `vite.config.ts`.

```bash
vp install            # Install dependencies (pnpm); also installs the Git hooks
vp run dev            # Rebuild on change (the proxy and the admin UI's pages) and restart the proxy on port 4143 (PI_SWITCHBOARD_DEV_PORT to change), with the variables in .env.dev
pnpm run check:all    # The gate: format, lint + type check, tests with coverage, fallow, build, smoke (the built CLI starts)
vp check --fix        # Format and apply lint fixes
vp test               # Offline tests (unit + integration), and the admin UI's pages in jsdom (test/web): no real login, no network beyond 127.0.0.1
pnpm run test:live    # Live conformance tests against real providers: uses the proxy's logins (~/.pi-switchboard, or PI_SWITCHBOARD_AGENT_DIR) and quota
pnpm run test:live:record [<api>/<scenario> ...]  # Re-record the replay fixtures: Anthropic (`anthropic-messages`), its second login (`anthropic-messages/second-login`) and OpenAI's ChatGPT sign-in (`openai-responses`), or the ones named, as `<api>` or `<api>/<scenario>` (needs logins made for recording)
pnpm run openai-spec:update <commit>  # Re-pin OpenAI's OpenAPI spec subset to a full commit SHA
pnpm run build        # Build for npm (ESM + .d.ts, `vp pack`), then the admin UI's pages into dist/admin-ui (`vite.admin.config.ts`)
pnpm run build:binary # Standalone binary for this machine (dist-bin/pi-switchboard), with the admin UI's pages embedded; needs Bun
pnpm run test:binary  # Build it, then run it against the fixtures (test/binary); needs Bun, not in the gate
pnpm run test:design  # Build, then draw the admin UI in Chromium and check it against the UI kit (test/design); not in the gate
```

`dev` reads `.env.dev` when there is one (gitignored, like every `.env.*`), so the admin UI can be on in every dev run. It needs a GitHub App for sign-in ([`docs/admin-ui.md`](docs/admin-ui.md)); with the App's callback at `http://127.0.0.1:4142/admin/auth/callback`, the default admin port, a `.env.dev` like this opens the admin UI at `http://127.0.0.1:4142/admin/`:

```bash
PI_SWITCHBOARD_ADMIN_UI=true
PI_SWITCHBOARD_ADMIN_EDITORS=<your GitHub login>
PI_SWITCHBOARD_GITHUB_CLIENT_ID_FILE=/absolute/path/to/client-id
PI_SWITCHBOARD_GITHUB_CLIENT_SECRET_FILE=/absolute/path/to/client-secret
PI_SWITCHBOARD_ADMIN_SESSION_KEY_FILE=/absolute/path/to/session-key
```

`check:all` (`scripts/gate.ts`) is the one definition of "green": the pre-commit hook, CI, and the release workflow all run it.

Offline tests run with pi pointed at an empty agent directory and credential env vars removed (`test/setup/offline.ts`). Tests that need models or an upstream build them with `test/fixtures/agent-dir.ts` and the local mock provider in `test/fixtures/mock-provider.ts`, which serves scripted replies or replays real provider traffic recorded by `test:live:record` (`test/fixtures/recording.ts`, `test/fixtures/recordings/`). Recording forwards pi's real requests to the provider through a local recorder and saves the responses without credentials; it refuses to save one that contains a credential. Set `PI_SWITCHBOARD_RECORD_AGENT_DIR` to a pi agent directory with a login made for recording: never a copy of a login another pi or proxy uses, because refreshing an expired token rotates it under every copy. Recordings go to `test/fixtures/recordings/` unless `PI_SWITCHBOARD_RECORD_OUT_DIR` names another directory (a relative path is taken from the working directory).

Environment variables for the on-demand test runs:

| Variable | Set by | Meaning |
|---|---|---|
| `PI_SWITCHBOARD_LIVE_TESTS` | `pnpm run test:live` | `1` adds the `live` test project (`test/conformance/`), which calls real providers with the proxy's logins (`vite.config.ts`) |
| `PI_SWITCHBOARD_BINARY_TESTS` | `pnpm run test:binary`, the `binary` CI job | `1` adds the `binary` test project (`test/binary/`), which runs the built standalone binary; build it first (`test:binary` does) |
| `PI_SWITCHBOARD_BINARY` | `binary.yml`'s Windows tests | The binary `test/binary/` runs, instead of this machine's build in `dist-bin/` |
| `PI_SWITCHBOARD_DESIGN_TESTS` | `pnpm run test:design`, the `design` CI job | `1` adds the `design` test project (`test/design/`), which draws the built admin UI in Playwright's Chromium and checks it against `docs/design/viaanix-ui-kit.html`; build first (`test:design` does), and install the browser once with `pnpm exec playwright install chromium` |
| `PI_SWITCHBOARD_DESIGN_CHROMIUM` | you, optionally | A Chromium already on this machine (such as `/usr/bin/chromium`) for `test:design` to use instead of Playwright's own |
| `PI_SWITCHBOARD_RECORD_AGENT_DIR` | you, for `test:live:record` | The pi agent directory holding the logins made for recording |
| `PI_SWITCHBOARD_RECORD_OUT_DIR` | you, optionally | Where recordings are saved instead of `test/fixtures/recordings/` |
| `PI_SWITCHBOARD_RECORD_UPSTREAM` | the recorder's offline test | One origin every provider's recorder forwards to, instead of each provider's own (`https://api.anthropic.com`, `https://api.openai.com`); the test points it at its mock. Leave it unset to record real traffic |

`test/integration/openai-spec.test.ts` checks the stable surface against OpenAI's published OpenAPI spec, pinned to one commit of [`openai/openai-openapi`](https://github.com/openai/openai-openapi) in `test/fixtures/openai-spec/openapi-subset.json`. Every response body, stream chunk and error body has to validate against OpenAI's schema for it. Every request field and enum value the proxy accepts has to exist in OpenAI's request, and every one OpenAI has that the proxy doesn't accept is listed in the test with the reason. To move the pin, run `openai-spec:update` with the new commit. If OpenAI added a field or value, the test fails until you accept it or list it.

### Tooling

- **Vite+** — one toolchain: Oxfmt (format), Oxlint with tsgolint (type-aware lint and type check), Vitest (tests, with v8 coverage in the gate), tsdown (`vp pack`), and Git hooks (`.vite-hooks/`)
- **fallow** — dead code, duplication and complexity from the module graph (`.fallowrc.jsonc`); the gate fails on any finding
- **pnpm** — package manager, driven by `vp`
- **Node.js** — runtime (`@hono/node-server`)
- **commitlint** — conventional commits (`commit-msg` hook)
- **GitHub Actions** — `ci.yml` (the gate on pull requests into `dev`/`main`, pushes to `dev` and the merge queue, plus the `binary` job, which builds and tests the standalone binary with Bun, and the `design` job, which checks the admin UI against the UI kit in Playwright's Chromium and keeps the screenshots of a failed run), `secret-scan.yml` (gitleaks on every pushed commit), `claude-pr-review.yml` (manual Claude review), `publish.yml` (the release, run by hand on `main`, then the image, package and binaries)
- **Bun** — build-only: compiles the standalone binary (`scripts/build-binary.ts`, `src/standalone/main.ts`); nothing else runs on it

### Releasing

A release is cut by hand, by the maintainer:

1. Merge `dev` into `main`.
2. Pick the version from the commit types since the last release: `fix` is a patch, `feat` a minor. While on 0.x a breaking change is a minor too; 1.0.0 is released deliberately.
3. Run the release workflow on `main`: `gh workflow run publish.yml --ref main -f version=0.5.0`.

The run refuses a version that is not above `package.json`'s or whose tag exists. It bumps `package.json`, runs the gate on that commit, pushes it to `main` with its `pi-switchboard-v<version>` tag, and creates the GitHub release with notes generated from the merged pull requests. Then it publishes the image, the pi package on GitHub Packages and the binaries from the tag (npmjs is [#59](https://github.com/vx-daniel/pi-switchboard/issues/59)). Merge `main` back into `dev` afterwards so `dev` has the version. The [GitHub releases](https://github.com/vx-daniel/pi-switchboard/releases) are the changelog; `CHANGELOG.md` ends at 0.4.0.
