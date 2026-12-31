# Architecture

One process serves the API. A request passes through the HTTP layer to routing, which picks the model and the login, and pi's SDK calls the provider with the proxy's credentials. The proxy's own directory (`~/.pi-switchboard` by default, `PI_SWITCHBOARD_AGENT_DIR`; never pi's `~/.pi/agent` unless the operator points it there, #408) holds what the process reads and keeps: its logins and models, in pi's formats, its `proxy-config.json`, the stats and activity files, and the rest of [its files](configuration.md#where-the-files-are). With a shared credential store on (#401), the logins' tokens live in a DynamoDB table instead of `auth.json` ([Sharing logins across proxies](shared-credentials.md)). The console, when the proxy runs as `pi-switchboard tui`, is the same process; so is the admin UI (#367), when it is on, on its own listener under `/admin/` with GitHub sign-in ([The admin UI](admin-ui.md)). Both read the live state and write the config; every change either makes is recorded in the activity file (#434).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/architecture-dark.svg">
  <img alt="pi-switchboard's architecture: clients, the HTTP layer, routing, pi's SDK and the providers, with the proxy's directory, the console, the admin UI and the pi extension" src="diagrams/architecture.svg">
</picture>

## A chat request, end to end

Before any provider is called, a chat request is checked and its route planned: the host/origin guard when it is on, the body size limit, proxy auth and strict validation (or, with `unsupportedParams: "drop"`, the unsupported fields dropped, #507), then a model or alias the exposure config exposes, the candidates it may run on (an alias's targets, each under every login, in the order `routing.logins.strategy` gives, #511), and a login pi can resolve for them. A request that fails any of these is answered at once and counted as rejected; a credential the shared store can't read in time is a 503 (#401). The rest call the candidates in order through pi. A failure before the answer started moves to the next candidate only when the alias's `fallbackOn`, or `routing.logins.fallbackOn` between logins, names its class ([Routing](routing.md)). A Responses API request (`POST /v1/responses`, when on) is translated into a chat request first and runs the same way; only its answer is shaped differently.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/chat-request-dark.svg">
  <img alt="A chat request: checks, the route plan, calls through pi, and the fallback loop until an answer or an error" src="diagrams/chat-request.svg">
</picture>

## Where the numbers come from

Every request is recorded in memory as it happens: the HTTP requests, the chat requests with their models and timings, and the totals per route. The console and the admin UI read these live, and the stats recorder writes them to `pi-switchboard-stats.sqlite` every 5 seconds, kept 30 days, with the project (#366) and job (#403) a request names, for the console's Stats view, the admin UI's pages, `GET /v1/switchboard/usage` and `GET /v1/switchboard/jobs/{job}/usage`. With `usageExport` on (#403), each upstream call's usage and each failed attempt also go to an OTLP collector the operator runs, as they happen. Provider answers feed the other store: each subscription's quota windows from its response headers, and the cooldowns a 429, 503 or 529 starts. The console's Accounts view, the admin UI's Accounts page, the health checks and `GET /v1/switchboard/models` read those.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/numbers-dark.svg">
  <img alt="Requests feed in-memory registries read live by the console and the admin UI, stored every 5 seconds in the stats file and sent to an opt-in OTLP collector; provider answers feed quota and cooldowns" src="diagrams/numbers.svg">
</picture>

The diagrams' sources are in [`diagrams/`](diagrams/): an HTML page per diagram and skin, and the SVG exported from it that these pages show.

## Where the code is

| Part | Source |
|---|---|
| Entry points | `src/index.ts` and `src/cli.ts` (the `pi-switchboard` command), `src/tui/command.ts` (`tui`), `src/doctor/command.ts` (`doctor`), `src/standalone/` (the standalone binary) |
| HTTP layer | `src/server/`: the Hono app and its middleware (`app.ts`, `middleware.ts`, `proxy-auth.ts`, `host-origin-guard.ts`), the process that runs and reloads the listeners (`proxy-process.ts`), the routes (`routes.ts`, `responses-route.ts`, `health.ts`, `usage.ts`, `job-usage.ts`, `cooldowns.ts`), the OpenAPI document (`openapi.ts`) and the error mapping (`errors.ts`) |
| Routing | `src/server/route-plan.ts`, `route-hops.ts`, `route-cooldowns.ts`, `route-reserve.ts` and `chat-dispatch.ts` (the candidates and the walk over them), `route-preview.ts` (a route planned without a request); `src/openai/model-exposure.ts`, `model-aliases.ts`, `model-families.ts` and `model-logins.ts` (what is exposed, aliases, family aliases, login order) |
| OpenAI shapes | `src/openai/`: request schemas and validation, unsupported fields (`unsupported-params.ts`), message and tool conversion, remote images, responses and SSE; `src/openai/responses-api/` for the Responses API |
| pi's SDK | `src/pi/`: the model runtime and credentials (`registry.ts`), calls (`complete.ts`), the `{provider}-N` logins (`accounts.ts`), the shared credential store (`credential-store/`), login flows and health, cooldowns, quota and availability |
| Numbers | `src/stats/` (the stats file, its projects and jobs, and the OTLP usage export `otlp-export.ts`), and the in-memory registries in `src/server/` (`http-requests.ts`, `active-requests.ts`, `route-totals.ts`) |
| The admin UI | `src/admin/`: the listener, GitHub sign-in and sessions (`app.ts`, `listen.ts`, `github.ts`, `sessions.ts`, `roles.ts`), its API (`api.ts` and the files beside it), and the web pages in `src/admin/web/` |
| Activity | `src/activity/`: the activity file, `pi-switchboard-activity.sqlite`, recording every change from the admin UI, the console and the pi extension (#434) |
| The console | `src/tui/` |
| The doctor | `src/doctor/`: reads the same reports as `/healthz/models` and `/healthz/creds`, and the stats file |
| Config | `src/config/`: `proxy-config.json`'s schema, flags and env vars |
| pi extension | `extensions/proxy/` (`/proxy` in pi); `src/sync/zed.ts` writes Zed's model list |

## Pi SDK layers used

- **`@earendil-works/pi-ai`** — types (`Model`, `Usage`, `AssistantMessageEvent`, `JsonObject`, `Tool`, …) and helpers: `getSupportedThinkingLevels` and `clampThinkingLevel` for `reasoning_effort`, `isContextOverflow` for `context_length_exceeded`. Tool parameters go to pi as plain JSON Schema (pi 1.5 dropped TypeBox from `pi-ai`, #360).
- **`@earendil-works/pi-coding-agent`** — `ModelRuntime` (credentials, catalog and request auth; completions run through its `streamSimple()`, non-streaming ones read the stream's final message), `SettingsManager` (pi's `enabledModels`), and the console's theme and clipboard
- **`@earendil-works/pi-tui`** — the console's terminal rendering

Requires Pi 1.11 (`^1.11.0`). Pi 1.11.0 is the first whose catalogue has Claude Opus 5.6 and Sonnet 5.6. Pi 1.0 is the first release whose Anthropic client identifies as Claude Code 2.1.280, which Anthropic requires for Opus 5.5 and Fable 5.1; Pi 0.x identified as 2.1.75 and those models were refused. Pi 1.5.0 is the first that takes tool parameters without TypeBox, which the proxy relies on; pi 1.8.0 is the first whose catalogue has Amazon Ergo 1.0 (#410, #422); pi 1.9.0 is the first whose Bedrock adapter refuses a custom `fetch`, so the proxy passes it none. pi-ai carries one patch, applied at install from `patches/` (pnpm-workspace.yaml's `patchedDependencies`): its Bedrock client follows `maxRetries` instead of the AWS SDK's 3 attempts (earendil-works/pi#8681; PLAN "No hidden SDK retries"). The image and the binaries are built with it; the npm package leaves pi-ai to its installer, so an install from it runs pi-ai unpatched.
