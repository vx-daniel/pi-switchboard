# pi-switchboard documentation

pi-switchboard is an HTTP API over pi's models, logins and providers that speaks OpenAI's API, run on your own machine or on a remote one you operate through its admin UI. The [project README](../README.md) says what it does and shows a first request; these pages cover the rest.

## Where to start

- **Trying it on your machine:** [Installing](install.md), then [The console](console.md) to log in and watch requests.
- **Running it for a team or a server:** [Running in Docker](docker.md), including [a remote instance operated through the admin UI](docker.md#a-remote-instance-run-from-the-admin-ui), or the standalone binary in [Installing](install.md); then [Configuration](configuration.md) and [Security](security.md).
- **Watching and changing it from a browser:** [The admin UI](admin-ui.md), page by page with screenshots.
- **Pointing a client at it:** [The HTTP API](api.md), and the [API reference](api-reference.md) for the OpenAPI document and the docs page.
- **Routing across models and logins:** [Routing](routing.md) and [Several logins per provider](logins.md).
- **Using it from inside pi:** [Pi Integration](pi-extension.md).
- **Upgrading from an earlier release:** [Upgrading](migration.md).

## Pages

| Page | What it covers |
|---|---|
| [Running in Docker](docker.md) | The image and its tags, Compose and `docker run`, logging in, configuration, exposure, upgrading, troubleshooting; a remote instance operated through the admin UI (the GitHub App, TLS, the shared logins, emergency access over SSM) |
| [Installing](install.md) | Which install to choose, compared; prerequisites; the npm package and the pi package; Docker; the standalone binary; running in the background |
| [Configuration](configuration.md) | Where settings come from and where the files are, every setting in one table, a complete `proxy-config.json`; checking the setup with `pi-switchboard doctor`; then what comes from pi, [local models](configuration.md#local-models) (Ollama, LM Studio, vLLM, llama.cpp), logging, proxy authentication and the usage export |
| [API reference](api-reference.md) | The OpenAPI document, using it in other tools, and the Swagger UI docs page |
| [The HTTP API](api.md) | Endpoints, the API document, usage and health checks, chat completion features and dropping unsupported fields instead, the Responses API, model IDs and exposure, a per-request API key, usage by project and by job, compatibility and errors |
| [Routing](routing.md) | Aliases, fallback chains, reasoning effort per alias, family aliases, cooldowns, quota |
| [Several logins per provider](logins.md) | A second subscription to the same provider, how the proxy picks the login, the logins' order and disabling, and logging a login in again |
| [Sharing logins across proxies](shared-credentials.md) | Several proxies serving the same logins from a DynamoDB table, so one can fail without the others losing their models; the table, its IAM policy, and what changes |
| [Prompt caching](caching.md) | How each provider caches, reading cache hits and writes, keeping a prompt cacheable, routing's effect on the cache, `PI_CACHE_RETENTION` and when it pays; what `pi-switchboard doctor` checks for you |
| [Projects and budgets](projects.md) | Counting usage per project with `X-Switchboard-Project`, budgets per stats window, and where they show |
| [The console](console.md) | `pi-switchboard tui`: requests, accounts and logins, stats, models and aliases, settings, and the doctor's findings |
| [The admin UI](admin-ui.md) | Each page of the web admin UI, with screenshots; setting it up with your own GitHub App, who may sign in, its settings and secrets, serving it beyond this machine, and when it refuses to start; changing settings, aliases, logins and budgets from it; its API |
| [Pi Integration](pi-extension.md) | The `/proxy` commands and the settings panel inside pi |
| [Security](security.md) | The defaults: the bind address, remote images, size limits, timeouts |
| [Architecture](architecture.md) | How it fits together, a chat request end to end, and where the numbers come from, as diagrams; where the code is; pi's SDK layers |
| [Upgrading](migration.md) | Each release from 0.4 to 0.12.0, newest first: what a client or an operator will notice; and what the rename from pi-openai-proxy changed |

## For contributors

- [CONTRIBUTING.md](../CONTRIBUTING.md): the toolchain, the gate and the tests.
- [CONSTITUTION.md](../CONSTITUTION.md): the principles every change is checked against.
- [PLAN.md](../PLAN.md): the architecture, the API compatibility policy and the security boundaries in full.
- [ROADMAP.md](../ROADMAP.md) and [TODO.md](../TODO.md): what is done and what comes next.
- `diagrams/`: the diagrams these pages show, each as an HTML source per skin (Tokyo Night Light and Storm) and the SVG exported from it.
- `images/`: the screenshots these pages show; `images/admin-ui/` is the admin UI at 0.12.0 with demo data.
- `design/admin-ui-mock.html`: the admin UI redesign mock (#367, #438–#446), one page with demo data that fetches its fonts from Google when opened (online). It is a design reference, not the shipped UI: where it and the issues disagree, the issues win (the shipped UI, for one, bundles its fonts). The admin UI takes its layout from it.
- `design/viaanix-ui-kit.html`: the Viaanix One UI kit, which the admin UI takes its look from (colors in light and dark, type, corners, controls, tables, banners); it also fetches its fonts from Google. The admin UI departs from it in one place: no bar on a left edge, a border in the color instead.
- `reference/`, `engineering/` and `discovery/`: comparisons, analyses and research behind past decisions; `archive/`: plans from before the rename.
