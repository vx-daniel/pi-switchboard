# Upgrading

## From 0.11.0 to 0.12.0

Nothing to do to upgrade: no setting, file or route changes. The stable HTTP surface keeps its routes and validation. Two answers change: the built-in `opus-latest` and `sonnet-latest` aliases move to Claude 5.6, and a Claude 5.6 reply that fails a strict tool schema is sent once more instead of answered `502` (below).

### pi 1.11.0, up from 1.10.0

- **New in pi's catalogue:** Claude Opus 5.6 (`anthropic/claude-opus-5-6`) and Claude Sonnet 5.6 (`anthropic/claude-sonnet-5-6`), with efforts `low` to `max`. Like Opus and Sonnet 5.5, they take no temperature and can't turn thinking off: a request's effort `none` runs at `low`, an alias target set to `none` is left out (`effort-unsupported`), and a JSON `response_format` is refused with `422`. Also new: Gemini Helium (`google/gemini-helium`, `google-ai-ultra/gemini-helium`), GPT-6.3 Astra on Bedrock, Mistral 5 Flash and Nano, DeepSeek V4.1 Flash on many providers, and others.
- **The built-in `opus-latest` and `sonnet-latest` aliases, and any family alias on `anthropic/claude-opus` or `anthropic/claude-sonnet` without a pin, now serve 5.6** wherever 5.6 is exposed. To stay on 5.5, pin the alias ([Family aliases](routing.md#family-aliases-follow-the-newest-model)).
- **Models gone from pi's catalogue** stop being listed. An alias target that names one is reported as `target-not-exposed`, as before. Among them are OpenAI's `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `o3` and `o3-pro` on `openai` and `azure`; Z.ai's `glm-4.7`, `glm-5-turbo` and `glm-5.2`; several Cloudflare AI Gateway, OpenRouter, Together and Vercel AI Gateway models. Point such aliases at another model.
- **Claude 5.6 and strict tools:** pi sends a strict tool non-strict, and retries, when 5.6 refuses a schema keyword outside JSON Schema. When 5.6's output can't match a strict schema (`schema_enforcement_failed`), the proxy sends the request once more with its tools non-strict, so the client gets the answer. A stream is retried only if none of the failed reply's text or tool calls had gone out. Otherwise, or if the retry fails too, the client gets `502` `upstream_error`.
- **Fixes the proxy gets from pi:** Gemini models whose IDs have no version (`gemini-helium`, `gemini-pro-latest`) get a thinking level instead of a token budget; `gemini-flash-latest` no longer offers effort `minimal`, which Google refuses.
- **The pi-ai patch is carried forward** to 1.11.0, unchanged: earendil-works/pi#8681 is not in this release.

## From 0.10.0 to 0.11.0

### API changes

- **A JSON `response_format` is answered as JSON, or refused, on every API (#519, #520; constitution 3.21.0).** `json_schema` and `json_object` used to be dropped where an API had no field for them, so the answer was free text, often fenced. Now:
  - Anthropic: one forced tool call, answered with its input as bare JSON, `finish_reason: "stop"`, streamed and not. `strict` is not enforced.
  - Google: `responseMimeType: "application/json"`, with a `json_schema`'s schema as `responseJsonSchema`.
  - Codex: the Responses API's `text.format`, as on OpenAI's own Responses API.
  - Bedrock and Google's Interactions API can't be asked for JSON.

  **What can break:** a request the proxy can't honour gets a named `422` instead of a free-text `200`. That covers a JSON format on Bedrock or the Interactions API; on Anthropic with client `tools` or a `tool_choice`; on Anthropic with thinking on (send `reasoning_effort: "none"`; a judge alias with `reasoningEffort: none` already does); and on models that cannot turn thinking off (`claude-sonnet-5-5`, `claude-opus-5-5`, the `claude-fable-5` family). In an alias's chain, a model that can never answer is passed over, the first of the rest decides the `422`, and later models the request keeps from answering are left out of the chain.

## From 0.9.0 to 0.10.0

Nothing to do to upgrade unless several installs share one agent directory (below). The stable HTTP surface keeps its routes and, with the defaults, answers as before: each new behaviour below is off until you set it.

### Upgrade every pi-switchboard that shares an agent directory

The stats file is now schema version 5: `attempt_minutes` keeps a row per login, so two logins of one provider serving one model in one minute no longer merge under whichever wrote first (#459). The first 0.10 proxy to start migrates a version 4 file in place (it rebuilds that table, in one transaction) and keeps its rows; each old row keeps the login it recorded. A 0.9 proxy can't open a version 5 file, logs `newer than this pi-switchboard's`, and runs without stats, so going back to 0.9 after the upgrade means no stats until you move the file aside. When two installs share one agent directory, upgrade both, as for 0.8.

`cold_pct` ([Prompt caching](caching.md)) is now worked out per login and model: each login keeps its own cache, and rows from before the upgrade still merge a minute's logins of one model.

### Routing

- **Order a model's logins by quota left, opt-in (#511).** `routing.logins.strategy: "most-left"` tries first the login with the most of its tightest quota window left, so a provider's subscriptions wear down together instead of one after another; ties, and the default `"order"`, keep `routing.logins.order`. A login with no quota figure counts as full. Cooldowns, disabled logins, `routing.reserve` and `routing.logins.fallbackOn` work as before, on the order it gives ([Order and disabled logins](logins.md#order-and-disabled-logins)).
- **Fall back to a later model on a context overflow, opt-in (#504).** A new failure class, `context_overflow` (`400` `context_length_exceeded`, a provider's `413` included), moves an alias's chain on when its `fallbackOn` names it, to a later target that may have a larger window. It moves between models only: a `routing.logins.fallbackOn` that lists it is reset to the default (`["rate_limit"]`) with a config warning, since a model's logins share its window. It cools nothing. Without it in an alias's `fallbackOn`, the client gets the `400` as before ([Fallback](routing.md)).

### API changes

- **Drop unsupported fields instead of refusing them, opt-in (#507, constitution 3.20.0).** With `unsupportedParams: "drop"` (`--unsupported-params drop`, `PI_SWITCHBOARD_UNSUPPORTED_PARAMS=drop`; default `refuse`; applies at the next start), a field the proxy would refuse as unknown or unsupported, on chat completions and the Responses API, is removed and listed in `x_pi.dropped_params` (body and every stream chunk) and the log, never silently. Fields whose loss would change the answer unseen (`n` other than `1`, `store: true`, `logprobs`, the deprecated `functions`, output options such as `modalities`, the Responses API's stored state) are still refused ([Dropping unsupported fields instead](api.md#dropping-unsupported-fields-instead-unsupportedparams-drop)).

### Admin UI

- **The Overview's login breakdown comes from the stats file (#459):** the window's calls to each login with their estimated cost, where it used to show the calls tried since the proxy started. `GET /admin/api/overview` adds `logins` ([The API](admin-ui.md#the-api)). Accounts doesn't show spend yet (#515).

## From 0.8.2 to 0.9.0

Nothing to do to upgrade: no setting, file or route changes. The stable HTTP surface keeps its routes, but some upstream failures are answered differently: a Bedrock throttle is `429` `rate_limit` where it was `502` `upstream_error`, and a Google 429 now carries Google's wait in `retry-after`, or is `insufficient_quota` when that wait is past the usage-limit threshold (below). Aliases that name a model pi 1.10 dropped stop serving it (below).

The image and the release binaries carry a patch on pi-ai (Bedrock retries, below). An install from the npm package gets pi-ai from its installer, unpatched: there, a Bedrock throttle still waits out the AWS SDK's own retries.

### pi 1.10.0, up from 1.8.0 (#495)

- **New in pi's catalogue:** GPT-6.3 Astra (`openai/gpt-6.3-astra`, `openai-codex/gpt-6.3-astra`, `azure/gpt-6.3-astra`), which refuses effort `none` and `minimal`; the Google AI Ultra plan's models (`google-ai-ultra/…`, signed in with pi's `/login google-ai-ultra`); MiniMax M4, GLM 5.4 and GPT-5.4/5.5 on Bedrock, among others.
- **Models gone from pi's catalogue** stop being listed; an alias target that names one is reported as `target-not-exposed`, as before. Among them: on `radius`, `balanced`, `cheap`, `precise`, `claude-opus-4-5` and `gemini-4-argon`; on `github-copilot`, `claude-fable-5`, `gemini-4-argon`, `gemini-3.8-flash`, `grok-4.6` and `kimi-k3`; OpenRouter's and Vercel AI Gateway's `openai/o3`, `o3-pro`, `gpt-5-pro` and batch variants; Qwen Token Plan's `glm-5`, `kimi-k2.5` and `MiniMax-M2.5`. Point such aliases at another model.
- **Bedrock requests keep working, and a Bedrock throttle is a rate limit.** Since pi 1.9.0 its Bedrock adapter fails a request given a custom `fetch`, which the proxy passed to read a failed response; it now reads it through pi's `onResponse` hook instead, so a Bedrock 429's `retry-after` sets its cooldown. A throttle ("Too many tokens", which pi reports without a status) used to be answered `502` `upstream_error`, cooling nothing and moving no `fallbackOn: ["rate_limit"]` alias on; it is now `429` `rate_limit`, read from the status pi records beside the message. The AWS SDK client pi builds for Bedrock retried a throttle itself, up to 3 calls waiting out `retry-after` between them, before the fallback chain saw it; a patch on pi-ai now makes it follow pi's `maxRetries` (0 here), one call per attempt, until [pi#8681](https://github.com/earendil-works/pi/issues/8681) lands.
- **On Google AI Ultra's models, `tool_choice`, `stop` and `seed` reach Google**, in the Interactions API's `generation_config`: `required` as `any`, a named function as the only allowed tool. pi has no option for them on that API, so without this a client that asked for no tool call could get one.
- **Fixes the proxy gets from pi:** Qwen Token Plan's models with a thinking toggle (Qwen3.8, DeepSeek V4, Kimi K3.1) take effort `none` instead of running at `low`, from their new `thinkingLevelMap` in pi's catalogue.

### Routing

- **A Google rate limit cools for as long as Google says (#497).** A Google 429 used to cool its login for the growing default (60 s, then 180 s, …) whatever it said. The proxy now reads Google's response: the wait in its `RetryInfo` detail, else the message's "retry in …". A cooldown can now be shorter than 60 s, or as long as a quota's reset (an hour, a day), and a 429 the client gets carries that wait in `retry-after`, or is answered `insufficient_quota` when the wait is past the usage-limit threshold ([Cooldowns](routing.md#cooldowns)).

## From 0.8.1 to 0.8.2

Nothing to do to upgrade: no setting, file or route changes. The stable HTTP surface keeps its routes; one validation rule is relaxed (below).

### API changes

- **A tool schema may give `additionalProperties` as a schema (#489).** A typed map such as `{ "type": "object", "additionalProperties": { "type": "string" } }`, which Playwright MCP's `browser_drop` declares, was refused with `422`, failing every request that offered the tool. It is now checked like any other part of the schema and sent upstream as written. A `strict: true` tool with one goes without strict, as any schema outside pi's strict subset does. A schema-valued `additionalProperties` that uses something outside the supported subset (for example `$ref`) is still refused, with its path ([Tool schema policy](../PLAN.md#tool-schema-policy)).

### Admin UI

- **The Viaanix One UI kit's look (#491).** Light or dark as the system prefers (it used to be dark only), with the rail dark in both; Plus Jakarta Sans titles and Inter text, bundled and served by the admin listener as before. A selected row, the jump palette's current item, a setting opened by its address and the banners take a tint and a whole border in their colour. The traffic chart is drawn again when the system switches scheme. The layout and every page’s content are unchanged, apart from a panel’s buttons wrapping under its title on a narrow screen ([The pages](admin-ui.md#the-pages)).

## From 0.8.0 to 0.8.1

Nothing to do to upgrade: no setting, file or route changes behaviour unless you turn it on. The stable HTTP surface is unchanged.

### Admin UI

- **Log a dead login in again from the web, opt-in (#484, constitution 3.19.0).** With `adminUi.allowLogin` in `proxy-config.json` (or `PI_SWITCHBOARD_ADMIN_ALLOW_LOGIN`) on, an editor logs an existing account (OAuth) login in again from Accounts → the login → Health → **Log in again**. pi runs its own login in the proxy's process; the page shows the sign-in link and takes the code the provider shows. Off by default, and no admin route turns it on; never an API key, a new login or a logout. Turning it off and reloading stops a login that runs ([Logging a login in again](admin-ui.md#logging-a-login-in-again)).
- **A failing login is loud.** Accounts shows **credential failing** with since when and why; an alert over every page names each enabled login that fails, and a provider left with no working login; with the switch off, the alert gives the console command that logs the login in again on the proxy's machine.
- **New admin routes:** `POST /admin/api/logins/{login}/login-again`, `GET /admin/api/login-again`, `POST /admin/api/login-again/answer`, `DELETE /admin/api/login-again/{flow}`. `GET /admin/api/accounts` adds `credential` to each login, and `GET /admin/api/status` adds `logins`.

### Usage export

- **`login.failing` and `login.working` records (#484).** When a login's credential starts failing, the OTLP export sends a `login.failing` record (severity ERROR, with `switchboard.login` and `switchboard.reason`); when it works again, `login.working` (INFO). A collector can alert on the first and close the alert on the second ([Usage export](configuration.md#usage-export)).

## From 0.7 to 0.8

### Upgrade every pi-switchboard that shares an agent directory

The stats file is now schema version 4: it also counts each job's usage (`job_minutes`, #403). The first 0.8 proxy to start migrates a version 3 file in place and keeps its rows; a 0.7 proxy can't open a version 4 file, logs `newer than this pi-switchboard's`, and runs without stats. When two installs share one agent directory, upgrade both, as for 0.6.

### API changes

- **`X-Switchboard-Job` counts a request's usage under a job (#403),** read only with proxy auth on, never sent upstream; `GET /v1/switchboard/jobs/{job}/usage` lists a job's calls by login and model ([Usage by job](api.md#usage-by-job)).
- **`reasoning_effort` on a Bedrock model that takes no effort is dropped and reported as not applied (#422).** pi's Bedrock adapter sends a model that is neither Claude nor GPT an effort only as its `thinkingLevelMap` names it. Ergo, Nova, Grok, DeepSeek, MiniMax and others on Bedrock have no map, so they always ran at their own effort while the proxy reported the one asked. Now a requested effort on one is dropped, logged once per model at `info`, and reported as `x_pi.reasoning_effort: { "requested": "medium", "applied": null }`; one that leaves it out gets no default and no report. `GET /v1/switchboard/models` lists no efforts for them, and `x_pi.reasoning_effort.applied` may now be `null`. On GLM 5.3 and Kimi K3.1, whose maps name some levels, only those are listed, and another is clamped to one of them (`none` on GLM 5.3 runs at `low`).
- **`DELETE /v1/switchboard/cooldowns` leaves an editor's pause in place (#432, #464).** A login paused from the admin UI is ended there or in the console, where the change is recorded; the route still ends every other cooldown.

### Configuration

- **`usageExport` (#403):** sends each upstream call's usage and each failed attempt to an OpenTelemetry collector by OTLP/HTTP. Off unless set ([Usage export](configuration.md#usage-export)).

### Admin UI

- **It looks like the redesign mock (#367, #477)** (`docs/design/admin-ui-mock.html`): a rail of the pages in four groups, a top bar, and the pages in panels. The console's right-hand sidebar and status strip are gone from it; their figures are on Overview and Requests. The number keys follow the rail's order (`1` Overview to `9` Settings), and `s` no longer does anything.
- **The Logins page is folded into Connect.** An old `#/logins` bookmark opens Connect, whose Logins panel gives the command for this proxy's own directory.
- **Editors can do more from the web** (constitution 3.18.0): test a login with one 1-token completion (it spends that call's quota), pause a login for 15 minutes, 1 hour or 4 hours, reload the proxy, generate the proxy token (shown once) or turn auth on, set a provider's whole login order, and change the admin listener's editors, viewers, host, port and public URL. A viewer still only reads. [The admin UI](admin-ui.md) has each.
- **Owners from the environment (#428):** `PI_SWITCHBOARD_ADMIN_OWNERS` (or `PI_SWITCHBOARD_ADMIN_OWNERS_FILE`) names GitHub logins that are always editors and that no admin route can remove: the way back in when the lists are wrong.
- **A new file, `pi-switchboard-activity.sqlite`, in the proxy's directory,** keeps the changes people make from the admin UI, the console and the pi extension for 90 days ([Activity](admin-ui.md#changing-settings)).

### Docker

- **The token may come from the volume's config file (#474).** With `PI_SWITCHBOARD_AUTH_TOKEN` unset, the image reads `authToken` from `proxy-config.json` in its volume, the file the admin UI's **Generate new token** writes; `compose.yaml` passes the variable only when it is set. It still refuses to start with no token anywhere, or with the variable set but empty ([Docker](docker.md)).

### Doctor

- **Three new checks (#437):** an alias whose target's provider has no login (`alias-no-login`, a warning), requests in the last hour that failed with no path through (`no-path-failures`, a warning, counting only 429 and 5xx answers), and logins not tested in 7 days (`login-untested`, advice). `pi-switchboard doctor` still exits 1 only for an error, so a script that runs it sees no new failures.

### pi 1.8.0, up from 1.5.2 (#422)

- **Amazon Ergo 1.0 is in pi's catalogue (#410):** `amazon-bedrock/global.amazon.ergo-1.0` and `us.amazon.ergo-1.0` (Bedrock's inference profiles), `openrouter/amazon/ergo-1.0` and `vercel-ai-gateway/amazon/ergo-1.0`. A Bedrock login is pi's: `AWS_BEARER_TOKEN_BEDROCK`, or the AWS credential chain.
- **Models gone from pi's catalogue** stop being listed. The proxy still starts: an alias target that names one is left out of the chain and reported as `target-not-exposed` on `/healthz/models` and by `pi-switchboard doctor`, and an alias left with no target is no longer listed, so a request naming it gets `404` `model_not_found`. Among them: `anthropic/claude-sonnet-4-5`, `openai/gpt-5-chat-latest`, `openai/o1`, `openai/o3-mini`, `openai/o4-mini`, `openai/gpt-4.1-nano`, Groq's `llama-3.1-8b-instant`, `llama-3.3-70b-versatile` and `qwen/qwen3.6-27b`, Mistral's `devstral-*` and `mistral-medium-3.5`, and Bedrock's Claude Sonnet 4 profiles. Point such aliases at another model.
- **Fixes the proxy gets from pi:** Groq no longer refuses a tool call that leaves out an optional argument; OpenAI tools with an untyped schema node (`items: {}`) go non-strict instead of failing with `400`; OpenAI-compatible providers other than OpenAI get system messages with the `system` role (Groq's Qwen refused them); Codex honours a model's `maxTokens` and starts GPT-6 at the level asked; and pi's own sign-in for Codex, Anthropic or Radius no longer fails with `State mismatch.` the second time in one process, which the console's `n` runs.
- **Unchanged:** Anthropic message threads stay off (#361), though pi 1.6 turns them on for any provider on `api.anthropic.com`.

## From 0.6 to 0.7

### pi-switchboard runs from its own directory (#408)

The proxy no longer reads pi's agent directory (`~/.pi/agent`, or `PI_CODING_AGENT_DIR`). It runs from its own, `~/.pi-switchboard`, or the directory `PI_SWITCHBOARD_AGENT_DIR` names, so your pi setup no longer changes what it serves ([Where the files are](configuration.md#where-the-files-are)).

- **Sign the proxy in again.** Its logins are its own now: on the first start it has none, and says so in its log, naming both directories. Use `pi-switchboard tui` (`n`), or `PI_CODING_AGENT_DIR=~/.pi-switchboard pi auth login <provider>`. Never copy pi's `auth.json` across: a token refresh in one copy kills the login in the other.
- **Or keep the old behaviour:** set `PI_SWITCHBOARD_AGENT_DIR=~/.pi/agent`, and the proxy serves pi's logins, `models.json` and `enabledModels` as before.
- **Copy your settings yourself.** Nothing moves on its own: the proxy doesn't read pi's directory. To keep your token, aliases and routing, `mkdir -m 700 -p ~/.pi-switchboard && install -m 600 ~/.pi/agent/proxy-config.json ~/.pi-switchboard/` before the first start (the file holds your token: keep the directory yours alone; the proxy warns if others can reach it). Until you do, the proxy warns on each start that it isn't reading pi's copy. Copy `models.json` and `settings.json` (`enabledModels`, for `scoped` exposure) the same way if the proxy should keep them. The stats file starts afresh.
- **The pi extension** starts the proxy in the same directory, lists the proxy's models rather than pi's in `/proxy verify`, `/proxy models`, `/proxy zed-sync` and the model picker, and keeps its PID file there. Stop a proxy it started detached before upgrading: the new extension looks for the PID file in the new directory.
- **Docker keeps its volume.** The image sets `PI_SWITCHBOARD_AGENT_DIR` to its volume, which keeps its path. A volume made by an earlier image is open to other users and the proxy warns about it at every start: `docker compose exec proxy chmod 700 /home/node/.pi/agent` ([Upgrading](docker.md#upgrading)).

### API changes

- **Claude models run at the effort asked for (#397).** pi 1.5 sends Claude 5.x models (Sonnet, Opus, Haiku and Fable 5.x) a fixed top-level effort of `low` and the asked `reasoning_effort` only as a trailing marker, which the model follows as `low`: in 0.6.0 every such request ran at low effort, whatever it asked. The proxy now gives pi these models without mid-conversation effort, so the effort decided is the top-level one. A `models.json` override of `compat.supportsMidConvoEffort: false` put in place to work around it can go.
- **A request without `reasoning_effort` runs at `medium` on any model that reasons (#397),** the new `defaultReasoningEffort` setting, reported as `x_pi.reasoning_effort: { "requested": null, "applied": "medium" }`. This is every API, not only Claude: older Claude models with budget thinking (such as Sonnet 4.5), Gemini, Codex, Bedrock, and any `models.json` model marked `reasoning: true` (a local or tailnet server included, which now receives an effort) all now think where such a request used to run as the provider's adapter left it, often with thinking off. Expect more output tokens, cost and time per request. Set `defaultReasoningEffort` to `none` to keep thinking off by default; a model without reasoning is unchanged.
- **On a Claude model, `temperature` stops reaching the model when the default turns thinking on (#397).** Claude refuses a temperature with thinking on, so pi leaves it out (a listed drop, logged at `info` the first time per model). A request that sends `temperature` and no `reasoning_effort` to, say, Claude Sonnet 4.5 used to run at that temperature with thinking off; it now runs with thinking at `medium` and no temperature. Send `reasoning_effort: "none"` with it, or set `defaultReasoningEffort: none`, to keep the temperature.
- **Claude's effort is now part of each request's cached prompt (#397).** pi 1.5 kept Claude's top-level effort fixed at `low` so that a change of effort didn't change the cached prefix. The decided effort is the top-level one now, so a client that changes `reasoning_effort` within a conversation starts a new prompt cache at the change. One effort for the whole conversation keeps the cache.
- **An organization that caps Claude's effort (#397).** Anthropic lets an organization cap effort and refuses a request above the cap. pi's fixed `low` stayed under any cap; a request without `reasoning_effort` now asks for `medium`, so on an organization capped lower, set `defaultReasoningEffort` to the cap (or `none`).
- **A forced tool reaches the Responses API in its own shape (#365).** A `tool_choice` naming a function went to Codex, OpenAI's Responses API and Azure's in chat completions' shape (`{ "type": "function", "function": { "name": … } }`); Codex refused it and the client got `502`. It now goes as `{ "type": "function", "name": … }`, so forcing a tool works on those models, from `POST /v1/chat/completions` and `POST /v1/responses` alike.
- **`openai-responses` and `azure-openai-responses` models get only the fields the Responses API defines (#365).** `response_format` goes as `text.format`, the Responses API's field for it, where it used to go as chat completions' `response_format`; `stop`, `seed`, `frequency_penalty`, `presence_penalty` and `prediction`, which the Responses API doesn't define, are no longer sent, as for other APIs without them.
- **A provider's `404` about the model is `404` `model_not_found`, not `502` `upstream_error` (#355),** such as an OpenAI key without access to the model ("The model … does not exist or you do not have access to it"), Anthropic's `not_found_error` for a model, or Azure's `DeploymentNotFound`. It is the `refused` class: an alias's `fallbackOn` moves on it only if it names `refused`, where it used to move on `upstream_error`, so a chain that relied on `upstream_error` to pass such a model needs `refused` added. The model shows as `refused` in `/v1/switchboard/models` until it answers. A `404` whose text doesn't name the model (OpenRouter's "No endpoints found that support tool use", a wrong custom `baseUrl` with no body) is still `502` `upstream_error`.
- **A provider's `402` (credit exhausted, billing lapsed) is `429` `insufficient_quota` with `x-should-retry: false`, not `502` (#356).** It is the `rate_limit` class, so the login cools down (60 s, then growing) and an alias with `rate_limit` in `fallbackOn` moves on, where it used to move only on `upstream_error`.
- **A `tool` message's `content` may be an array of `text` parts (#416),** as OpenAI's API takes it (docker-agent sends parts), where only a string was accepted. The parts are joined with nothing between them, and a part's `prompt_cache_breakpoint` reaches OpenAI's own API (`api.openai.com`) as on any other text part, so breakpoints on tool results now count there.
- **`GET /healthz/creds` with the [shared credential store](shared-credentials.md) on (#401):** it gains a `credentialStore` section (whether the table is reachable, each login's version and lease holder, never a credential), and answers `503` `unavailable` while the table can't be reached. A monitor watching it sees that as a new reason to fail. With the store off, it is unchanged.

### Configuration

- **`defaultReasoningEffort` (#397):** the effort a model that reasons runs at when a request sets none, default `medium`. Flag `--default-reasoning-effort`, variable `PI_SWITCHBOARD_DEFAULT_REASONING_EFFORT`; also in the console's, the admin UI's and the extension's settings.
- **Give the proxy 30 s to stop (#405).** On `SIGTERM` or `SIGINT` it still closes its listeners and gives requests in flight 10 s. Then it ends the ones still running, starts no new token refresh, and exits only once a refresh pi has already started (up to 15 s) is saved: exiting in between could leave only the spent refresh token, and the login would need signing in again. A request whose credential check the stop cancelled gets `503` `proxy_stopping`, and nothing is held against its login. A second signal (Ctrl-C twice) exits at once; a wrapper that forwards Ctrl-C as a second `SIGINT` (`npm run`, `npx`) does the same, so start the proxy directly to keep the wait. `compose.yaml` sets `stop_grace_period: 30s`; with `docker run`, pass `--stop-timeout 30`; under systemd or another supervisor, allow 30 s before it kills the process ([Docker](docker.md#without-compose)).

### New in 0.7

- An opt-in [shared credential store](shared-credentials.md) over DynamoDB, so proxies on several machines serve one set of logins, each refreshed once across the pool (#401). Off unless `credentialStore` is set. The console moves a proxy's own `auth.json` logins into it (`m`) ([Moving your logins in](shared-credentials.md#moving-your-logins-in)).
- `GET /v1/switchboard/models` reports `instance` and `process`, which tell apart answers from different proxies behind one address ([The API](api.md)).

## From 0.5 to 0.6

### Upgrade every pi-switchboard that shares an agent directory

The stats file is now schema version 3: it also counts each [project](projects.md)'s usage (#366). The first new proxy to start migrates a version 2 file in place and keeps its rows; a 0.5 proxy can't open a version 3 file, logs `newer than this pi-switchboard's`, and runs without stats. When two installs share one agent directory, upgrade both, as for 0.5.

### API changes

- **An error's `param` names a nested field as OpenAI does (#342):** an array index in brackets, `messages[0].content[1].type`, where some errors said `messages.0.content.1.type`. On `POST /v1/chat/completions` that is every `400` or `422` from request validation at a path through an array, such as inside `messages` or `tools` (a field OpenAI doesn't define, an assistant field accepted only empty, a wrong type or value, a role the proxy doesn't take, a malformed `prompt_cache_breakpoint`); message conversion, tool schema and remote-image errors already used brackets. On `POST /v1/responses` it is the same validation errors inside `input` and `tools`, the named `422` for a non-function tool (`tools[0].type`) or another `include` (`include[0]`), and the `400` for a reasoning item (`input[1].encrypted_content`, `input[1]`). A validation message that quotes the path (`Invalid value for '…'`, `Unknown parameter(s): …`) uses the same form. Top-level fields (`param: n`) are unchanged. A client that matched the dotted form should match the bracketed one.
- **A tool's `parameters` reach the provider as the client wrote them (#360).** The proxy used to rebuild each schema as TypeBox, which pi 1.5 no longer uses: an `enum` went out as an `anyOf` of `const` branches, `type: ["string", "null"]` as an `anyOf` with `null`, and `{ "type": "object" }` with `properties: {}` added. Now the schema is checked against the same subset, refused with the same `422`s, and passed on unchanged but for `$schema`, `$id` and `$comment`. Since an enum's `type` now reaches the provider too, it must be `"string"` or `["string", "null"]`; any other is a `422`, where it used to be dropped.
- **A connection that times out before it opens is a `timeout`, not an `upstream_error` (#360).** pi 1.5 adds the reason to a connection failure, so the proxy now tells a connect timeout (`504`) from a refused or dropped connection (still `502`). An alias's `fallbackOn` moves on it only if it names `timeout`.
- **Zhipu/Z.ai's code `1308` is a usage limit (#360):** `429` `insufficient_quota`, as for other plans' usage limits, whatever its message says.
- **`X-Switchboard-Project` counts a request's usage under a project (#366),** read only with proxy auth on (without a token it is ignored). With auth on, a label that isn't one (1 to 64 characters: a letter or digit, then letters, digits and `._:/@-`) is a `400` naming the header. `GET /v1/switchboard/usage` gains `projects`, each with `budget_usd`. Clients that don't send the header see no change ([Projects and budgets](projects.md)).
- **`GET /v1/switchboard/models`: a model's `cooldown` and `quota` are those of the login a request would call now, and the new `routing` field says which (#379).** They used to be the first login's, so with several logins a model read as cooling down, with a `rejected` quota, while a request was served by the second. Now a cooling login that routing would pass over leaves the model's `cooldown` `null`; when every login is cooling, it is the one that ends first. `routing` lists the model and login a request would call (`next`) and those it would skip (`skipped`), including a login below its `routing.reserve` and, for an alias, a target whose logins are all cooling. Each login's own `cooldown` and `quota` are unchanged in `logins`. A client that read the model-level fields as the first login's should read `logins[0]` instead.
- **A quota's `status` lapses at Anthropic's own reset time (#382).** `quota` on `/v1/switchboard/models` gains `status_resets_at` (Unix seconds) and `status_window` (such as `five_hour`), and `/healthz/creds` gains `statusResetsAt` and `statusWindow`. Once the reset time passes, `status` is `null` until the login's next response, and a window that resets earlier no longer ends it: a `rejected` used to stay until any window reset or another call replaced it.
- **A target skipped for its quota reserve no longer fails the request with its credential (#381).** Before calling anything, a request checks the credential of the first target it would use. That check skipped targets in cooldown but not those below `routing.reserve`, so a login the reserve routed around could answer `502` `upstream_credentials_missing` when its credential didn't resolve. The check now skips the same targets the request does.

### Configuration

- **`budgets` (#366):** US dollars per project per stats window (`today`, `week`, `all`), shown beside each project's usage in the usage route, the console's Stats view and the admin UI's Stats tab, and checked by `pi-switchboard doctor` (`budget`). Reported, never enforced.

### pi

- **pi 1.5.2, up from 1.4.0 (#360).** Anthropic message threads, which pi 1.5.1 turns on for `api.anthropic.com`, stay off, and so does their beta header: every request still sends the whole conversation ([#361](https://github.com/vx-daniel/pi-switchboard/issues/361) tracks turning them on).
- **`pi auth login <provider>` logs in from a shell**, without starting a pi session ([Installing](install.md#headless-and-scripted-setup)).

### The admin UI

- **An admin web UI, off by default (#367).** With `adminUi.enabled` on, `pi-switchboard` opens a second listener (`127.0.0.1:4142`) where the people its editors and viewers lists name sign in through your own GitHub App, and see the proxy's requests live, its logins, models and aliases, stats and doctor's findings at `/admin/`. Editors also change what the console changes: `proxy-config.json`'s settings, the aliases, and the logins' order, labels and disabling, and they end cooldowns; each change is logged under `pi-switchboard.admin.audit` with who made it, and the proxy token stays in the console. The npm package, the Docker image and the standalone binary all carry the pages. With it on but unsafe or unconfigured (no sign-in secrets, nobody listed, a short session key, plain `http` beyond loopback), the proxy refuses to start and logs why. Nothing changes while it is off. See [The admin UI](admin-ui.md).

### The pi extension

- **The settings panel has a Responses API row, and `/proxy show` lists `responses api` (#342).** Until now `responsesApi` could be set only in `proxy-config.json` or the console.

## From 0.4 to 0.5

Nothing to change in `proxy-config.json`: every 0.4 file works unchanged. These are the changes a client or an operator may notice.

### Upgrade every pi-switchboard that shares an agent directory

The stats file, `pi-switchboard-stats.sqlite`, is now schema version 2: it also counts the requests that sent a `prompt_cache_key` (a count, never the key), for `pi-switchboard doctor` (#299). The first 0.5 proxy to start migrates a version 1 file in place and keeps its rows. A 0.4 proxy can't open a version 2 file: it logs `Stats are off: could not open …` with `newer than this proxy's`, and runs without stats.

So when two installs share one agent directory, such as the pi package and a standalone binary both reading `~/.pi/agent`, upgrade both. Logins and `proxy-config.json` are not affected.

### API changes

- **A plan's usage limit is `insufficient_quota`, not `rate_limit` (#199).** A Codex or Claude subscription's 5-hour or weekly cap (the provider's "usage limit" wording, or a wait of 5 minutes or more) now answers `429` with OpenAI's `insufficient_quota` type and code and the header `x-should-retry: false`, and no `retry-after`. The OpenAI SDKs then stop retrying, and Codex CLI stops. A client that matched `rate_limit` for this case should match `insufficient_quota` as well. Routing is unchanged: fallback and cooldowns treat both as `rate_limit` ([API compatibility](api.md#api-compatibility)).
- **A rate limit says how long to wait.** A `429` `rate_limit` now carries `retry-after` (seconds) and `retry-after-ms` when the provider said when to retry.
- **`n: 1` and `store: false` are accepted on chat completions (#197).** Both ask for what the proxy does anyway (one choice; nothing stored), so `1` or `null` for `n` and `false` or `null` for `store` are accepted and never sent upstream. Any other `n` and `store: true` are still a `422` naming the field. pi's `openai-completions` adapter sends `store: false` to a host it doesn't know, so pi can now use the proxy as an OpenAI-compatible provider.
- **`GET /v1/switchboard/usage` splits the cache tokens (#297).** `cache_tokens` (reads and writes together) is gone; each model and alias has `cache_read_tokens` and `cache_write_tokens` instead. `input_tokens` is unchanged, the uncached input: the whole prompt is the three together ([Usage over HTTP](api.md#usage-over-http)).
- **An empty `X-Switchboard-Upstream-Api-Key` is a `400` (#207)** on `/v1/chat/completions` and `/v1/responses`, before any call. It used to be sent as the provider key and fail upstream with a `502`.
- **Built-in `-latest` aliases (#231).** `GET /v1/models` lists `opus-latest`, `sonnet-latest`, `sol-latest` and the like for every family your exposed models belong to, after your own aliases. An alias of yours with the same name replaces the built-in one ([Family aliases](routing.md#family-aliases-follow-the-newest-model)).
- **Tool and `json_schema` descriptions keep their whitespace (#255).** They are text the model reads, so they are no longer trimmed.
- **New fields, nothing removed:** `availability` per model and `disabled` per login on `GET /v1/switchboard/models` (#174, #233); `loginsRegistered` and `loginsError` on `/healthz/creds` (#252); `loginDiagnostics` on `/healthz/models` (#233).

### Logs and the console

- **Proxy auth off is a warning on loopback too (#188).** It used to be a warning only beyond loopback. It now says who can use the proxy without a token, web pages in your browser included; a token, or the opt-in [host/origin guard](configuration.md#running-without-a-token) for web pages, answers it.
- **The console opens with a red popup while proxy auth is off (#287),** offering to generate or enter a token. `Esc` keeps auth off.
- **Nothing saves over a `proxy-config.json` that can't be read or parsed (#288).** The console and the settings panel refuse, saying why; `/proxy reset` still replaces it.

### New in 0.5

- `pi-switchboard doctor` checks the config and the prompt cache and recommends changes; the console shows the same findings in its Doctor view (`6`) ([Checking the setup](configuration.md#checking-the-setup-pi-switchboard-doctor)).
- The console's Settings view (`5`) edits the settings and restarts the server in place ([The console](console.md#the-console-logs-logins-and-status-at-a-terminal)).
- `routing.logins.order` and `routing.logins.disabled` put a login first or keep one out of routing, also from the console's Accounts view ([Order and disabled logins](logins.md#order-and-disabled-logins)).
- The opt-in host/origin guard (`hostOriginGuard`) refuses requests a web page could send ([Running without a token](configuration.md#running-without-a-token)).
- A [prompt caching](caching.md) guide.

### Unchanged

- pi 1.4.0, as in 0.4.
- The legacy Codex login (`openai-codex`, "OpenAI Codex (legacy)" in pi 1.4) works as before, quota included. Its traffic is no longer recorded for the offline tests (#238); the ChatGPT plan's `openai` sign-in is ([Quota](routing.md#quota)).

## From pi-openai-proxy

Version 0.1.0 renamed everything that carried the old name, with no aliases:

| Before | Now |
|---|---|
| package `@vx-daniel/pi-openai-proxy`, command `pi-openai-proxy` | `@vx-daniel/pi-switchboard`, `pi-switchboard` |
| env vars `PI_PROXY_*` (e.g. `PI_PROXY_AUTH_TOKEN`, `PI_PROXY_PORT`) | `PI_SWITCHBOARD_*` (`PI_SWITCHBOARD_AUTH_TOKEN`, `PI_SWITCHBOARD_PORT`, same suffixes) |
| header `X-Pi-Upstream-Api-Key` | `X-Switchboard-Upstream-Api-Key` |
| log categories `pi-openai-proxy.*` | `pi-switchboard.*` |

- **A `PI_PROXY_*` variable that is still set is not read.** The proxy warns about it at startup and names the replacement.
- **An old `PI_PROXY_AUTH_TOKEN` stops the proxy from starting** unless `PI_SWITCHBOARD_AUTH_TOKEN` or `--auth-token` is set. This applies even when it is empty, and even with a token in the config file. Ignoring it would quietly drop the token you meant.
- **A request with the old header gets a 400** that names the new one. It's checked after proxy auth, and only on `/v1/chat/completions` and `/v1/responses`, the routes that read the key.
- **Unchanged:** `proxy-config.json` in pi's agent directory (the proxy's own directory since 0.7, #408), the `/proxy` command and `x_pi`.
