# Claude's OpenAI compatibility layer vs pi-switchboard

Anthropic serves an OpenAI-compatible endpoint of its own
([OpenAI SDK compatibility](https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk),
read 2026-10-20). pi-switchboard does the same job, OpenAI clients talking to Claude, in a
different way. Anthropic's layer translates at Anthropic's endpoint and needs a Claude API key.
The proxy takes the OpenAI request, and pi sends it to Claude's native Messages API with pi's
login, OAuth included. This page compares the two field by field, for a Claude model
(`anthropic-messages`), as of pi-switchboard 0.11.0 with pi-ai ^1.11.0. It was first written on
`dev` after #144 with pi-ai 1.3.0 (#143). It covers `POST /v1/chat/completions`; the opt-in
Responses API (`POST /v1/responses`, #140) is translated into a chat request and runs the same
way, so the same rows apply to it ([docs/api.md](../api.md), "Responses API").

How each proxy-side claim is backed:
- **test:** an offline test asserts it;
- **code:** read from the source named;
- **probe:** observed on 2026-10-20 with a throwaway test against the mock provider; the rows it
  backed are now covered by tests (#145, #146) and tagged **test**;
- **live:** observed on 2026-10-20 through the proxy with the maintainer's OAuth login, each
  request capped at one output token. These rows are a snapshot: which Claude models refuse a
  field, and which ones pi treats specially, change with Anthropic's models and pi's catalog.
  Re-check them when either moves.

## The differences that matter

| | Anthropic's layer | pi-switchboard |
|---|---|---|
| Unsupported fields | most are silently ignored | rejected with a named 422 or 400, at the top level and inside messages, except the drops constitution principle I lists (test). With `unsupportedParams: "drop"` set by the operator (#507, off by default), the fields refused as unsupported or unknown are removed instead and listed in `x_pi.dropped_params`; fields that would change the answer unseen (`response_format`, `tools`, `n`, `logprobs`, `store`, `modalities`, `audio` and others) stay refused (test: `integration/unsupported-params.test.ts`) |
| Thinking | `reasoning_effort` ignored; a non-OpenAI `thinking` body field turns it on; the thinking is never returned | `reasoning_effort` becomes pi's thinking level, clamped to the model's levels (#43, test). Left out, a model that reasons runs at `defaultReasoningEffort` (default `medium`, #397), so thinking is on by default; an alias target's effort comes first, then the request's, then the default (#230; code: `src/server/alias-effort.ts`). The result is reported as `x_pi.reasoning_effort` (#175, test). Chat completions do not return the thinking; the Responses API returns it as `reasoning` items (#140; code: `src/openai/responses-api/output.ts`) |
| System and developer messages | all moved into `system`, joined with `\n`, wherever they appear | before the first turn they form the system prompt; later ones stay in place where the model's compat allows (#45, test) |
| Prompt caching | not supported | pi marks the system prompt, the last user message and the last tool with `cache_control` on every request (code: pi-ai `anthropic-messages.js`); cache reads come back as `prompt_tokens_details.cached_tokens` |
| Auth | Claude API key, plus `anthropic-workspace-id` for keys with access to several workspaces | pi's stored login (API key or OAuth, refreshed by pi), or a per-request key in `X-Switchboard-Upstream-Api-Key` |
| Errors | OpenAI's format with Claude's messages | OpenAI's format with fixed messages that never quote the provider; a provider 400 that isn't a context overflow is `400` `upstream_invalid_request` (#147, test) |

## Request fields

| Field | Anthropic's layer | pi-switchboard, Claude model |
|---|---|---|
| `model` | Claude model names | the proxy's public model ID or canonical `provider/model-id`; only exposed models (test) |
| `max_tokens`, `max_completion_tokens` | supported | supported; `max_completion_tokens` wins (code: `src/pi/complete.ts`, `generationOptions`) |
| `stream`, `stream_options` | supported | supported; `include_usage` adds the final usage chunk (test) |
| `temperature` | 0–1, above 1 capped at 1; below 1 is a 400 on Claude 4.7+ and Mythos Preview | 0–2 accepted. **pi leaves it out** whenever thinking is on, and for models whose pi catalog entry clears `compat.supportsTemperature` or sets `compat.supportsMidConvoEffort` (in pi-ai 1.11.0's `providers/data/anthropic.json`: Opus 4.7, 4.8, 5, 5.5 and 5.6, Sonnet 5, 5.5 and 5.6, Haiku 5.5, Fable 5.1 and 5.2) (pi-ai's `buildParams` in `api/anthropic-messages.js`; the proxy's copy of the rule is `src/pi/temperature.ts`). Since #397 a model that reasons thinks unless the request (or the alias, or `defaultReasoningEffort`) says `none`, so on such a model a temperature reaches Claude only with `reasoning_effort: "none"`. The live answers were taken on 2026-10-20, before #397 added the default effort: `temperature: 0.5` answered 200 on Haiku 5.5 and Opus 4.7, and Opus 4.6 answered 200 with it sent (live; the requests set no effort, and before #397 no effort meant thinking off). The proxy logs pi's drop, the first per model at `info` (constitution 3.2.0, #147, test: `integration/codex-temperature.test.ts`) |
| `top_p` | passed through; anything but `0.99` is a 400 on Claude 4.7+, as is sending it with `temperature` | sent as `top_p` (test: `payload-passthrough-providers.test.ts`). Claude's 400 answers **400** `upstream_invalid_request`: `top_p: 0.5` on Haiku 5.5, and `temperature` 0.5 with `top_p` 0.9 on Haiku 4.5 (live). `top_p: 0.99` on Haiku 5.5 answered 200 (live) (#147) |
| `stop` | non-whitespace sequences work | sent as `stop_sequences`, exactly as sent: `"\n\nHuman:"` stays `"\n\nHuman:"` (#145, test), and `"\n2"` stopped Haiku 4.5 after `1` (live). A sequence that is only whitespace, such as `"\n"`, is Claude's 400 `each stop sequence must contain non-whitespace`, answered **400** `upstream_invalid_request` (live; #147). Before #145 it was trimmed to `""`, which Claude refuses as well |
| `n` | must be 1 | `1` or `null` accepted (one choice is returned); any other value is a named 422 (#197, test) |
| `parallel_tool_calls` | supported | `false` becomes `disable_parallel_tool_use: true` on `tool_choice`, with `{type: "auto"}` when the request sets no `tool_choice` (test: `payload-passthrough-providers.test.ts`) |
| `tool_choice` | supported; forced (`required` or named) is an error on Opus 5.5, Sonnet 5.5, Fable 5.1 and Mythos 5.1 | translated: `auto`/`none` → `{type}`, `required` → `{type: "any"}`, named → `{type: "tool", name}` (test: `payload-passthrough-providers.test.ts`). On Opus 5.5 `required` and a named function answer **400** `upstream_invalid_request`, and `auto` answers 200; on Haiku 4.5 `required` answers 200 (live) (#147) |
| `reasoning_effort` | ignored | pi's thinking level, clamped (#43); `defaultReasoningEffort` when left out on a model that reasons (#397); reported as `x_pi.reasoning_effort` (#175) (test: `reasoning-effort.test.ts`, `default-reasoning-effort.test.ts`) |
| `response_format` | ignored | `json_schema` and `json_object`: one forced tool call, its schema the tool's `input_schema`, answered as bare JSON with `stop`; `strict` is not enforced (#519). A named 422 beside client `tools` or `tool_choice`, and with thinking on: since thinking is on by default (#397), send `reasoning_effort: "none"`. A model that cannot turn thinking off (such as `claude-sonnet-5-5`) can never be asked, and an alias's chain passes over it (#520). `text` sends nothing (test: `integration/json-output.test.ts`) |
| `metadata` | ignored | accepted; skipped for Anthropic, which takes only `user_id` (PLAN, listed drop) |
| `user` | ignored | sent as `metadata.user_id` (#48, test) |
| `seed`, `presence_penalty`, `frequency_penalty`, `prediction` | ignored | accepted; skipped for Anthropic (PLAN, listed drops) |
| `logprobs`, `top_logprobs`, `logit_bias` | ignored | rejected with 422 (test); with `unsupportedParams: "drop"`, `logit_bias` is dropped and reported, the other two stay refused (#507) |
| `store` | ignored | `false` or `null` accepted, never sent upstream; `true` is a named 422 (#197, test) |
| `service_tier`, `audio`, `modalities` | ignored | unknown parameters, 422 (spec check); with `unsupportedParams: "drop"`, `service_tier` is dropped and reported, `audio` and `modalities` stay refused (#507) |
| `prompt_cache_key` | not listed | accepted, 1–64 characters (longer is a 400); pi's session ID. On Anthropic pi sends it only as an `x-session-affinity` header, for a model whose compat sets `sendSessionAffinityHeaders` and a login that is not OAuth; a direct Anthropic login sends nothing (#39, test: `prompt-cache-key.test.ts`) |

### Tools

| Field | Anthropic's layer | pi-switchboard |
|---|---|---|
| `tools[].function.name`, `description`, `parameters` | supported | supported; `parameters` limited to a JSON Schema subset, other keywords get a 422 naming them (PLAN, "Tool schema policy"; test) |
| `tools[].function.strict` | ignored | strict sampling where pi marks the model strict-capable and the schema fits Anthropic's strict subset; otherwise sent without strict, silently (PLAN, "`strict` on function tools", a known gap by decision; test: `tool-strict.test.ts`). On Claude 5.6, pi (1.11.0) sends strict tools non-strict and retries when Claude refuses a schema keyword outside JSON Schema (such as `nullable`). When 5.6's output fails a strict schema (stop reason `schema_enforcement_failed`), the reply is unusable, and the proxy sends the request once more with every tool non-strict. A stream is retried only while none of its text or tool calls has gone out; otherwise, or when the retry fails too, the client gets **502** `upstream_error` (test: `integration/strict-retry.test.ts`) |
| `functions` (deprecated) | supported | rejected with 422 (test) |

### Messages

| Field | Anthropic's layer | pi-switchboard |
|---|---|---|
| `system` / `developer` `content` | supported, moved to the top | a string or text parts, parts joined with blank lines; leading turns become the system prompt, later ones stay in place where compat allows (#45, test: `system-messages.test.ts`, `messages.test.ts`) |
| `system` / `developer` / `user` / `assistant` `name` | ignored | accepted and dropped, a drop principle I lists, logged at debug by count (#146, test) |
| `user` `content` string, `text` parts | supported | supported, whitespace kept (#145, test). One that is only whitespace is dropped by pi, as the trimmed `""` was: a blank user turn before a real one answered 200 (live) |
| `user` `image_url` `url` | supported | base64 data URIs; remote URLs only with the remote-images setting on (test) |
| `user` `image_url` `detail` | ignored | accepted and dropped, a drop principle I lists, logged at debug by count (#146, test) |
| `prompt_cache_breakpoint` on a part | not listed | accepted; Claude's API has no such field, so it is dropped and logged at debug (constitution 3.1.0; code: `src/pi/cache-breakpoints.ts`). pi marks Claude's cache points with `cache_control` itself (code: pi-ai `anthropic-messages.js`) |
| `user` `input_audio`, `file` parts | ignored and stripped | rejected with 400 (test) |
| `assistant` `content` string | supported | supported, whitespace kept (#145) |
| `assistant` `content` array (`text`, `refusal`) | text supported, refusal ignored | string or `null` only; an array is rejected with 400 (code: `src/openai/schemas.ts`, `assistantMessageSchema`) |
| `assistant` `tool_calls` | supported | supported (test) |
| `assistant` `function_call`, `audio`, `refusal`, `annotations` | `function_call` supported, the others ignored | accepted empty, as an OpenAI SDK echoes a reply back: `null`, and `annotations` also `[]`; refused with a named 422 when set. `tool_calls: null` is no calls (#146, test) |
| `tool` `content` string | supported | supported, whitespace kept (#145, test). A whitespace-only result is sent as is, and Claude accepts it, as it did `""` (live) |
| `tool` `content` array of `text` | supported | supported, the parts joined exactly as sent; a part's `prompt_cache_breakpoint` is dropped as on a user part (#416, test: `messages.test.ts`, `validate.test.ts`) |
| `tool` `tool_call_id` | supported | supported (test) |
| `function` role (deprecated) | supported | rejected with 400 at `messages[N].role` (test: `validate.test.ts`) |

## Response fields

| Field | Anthropic's layer | pi-switchboard |
|---|---|---|
| `id`, `object`, `created`, `model` | supported | supported; `id` is the proxy's request ID, `model` the canonical ID of the model that answered, an alias's target after any fallback (test: `responses.test.ts`; code: `src/server/chat-dispatch.ts`) |
| `choices` | always one | always one (test) |
| `finish_reason`, `message.role`, `content`, `tool_calls` | supported | supported, checked against OpenAI's spec (#132, test) |
| `usage.prompt_tokens`, `completion_tokens`, `total_tokens` | supported | supported; `prompt_tokens` includes cache reads and writes (test) |
| `usage.prompt_tokens_details` | always empty | `cached_tokens` (cache reads) and `cache_write_tokens` (test) |
| `usage.completion_tokens_details` | always empty | not sent |
| `logprobs` | always empty | `null` (#132, test) |
| `message.refusal`, `message.audio`, `service_tier` | always empty | not sent |
| `system_fingerprint` | always empty | not sent (#132) |
| non-OpenAI data | none | `x_pi`: cost and cache token counts (test: `responses.test.ts`), and when they apply the alias named, the login that answered, the fallback attempts, the effort report and the dropped fields (code: `routeFields` in `src/openai/responses.ts`) |

## Headers

| Header | Anthropic's layer | pi-switchboard |
|---|---|---|
| `x-ratelimit-*`, `retry-after` | passed back | `x-ratelimit-*` not passed back. A rate limit whose wait the proxy read gets `retry-after` and `retry-after-ms`; a usage limit (a wait of 5 minutes or more, or Codex's wording) gets `429 insufficient_quota` and `x-should-retry: false` instead (#199, test: `limit-answer.test.ts`). The proxy reads a Claude subscription's quota headers for routing and shows them on `/healthz/creds` and `/v1/switchboard/models`, never on the response (#69; code: `src/pi/quota.ts`) |
| `request-id` | Anthropic's | `x-request-id`, the proxy's own request ID; `x-client-request-id` echoed when sent (code: `src/server/middleware.ts`; test: `chat-validation.test.ts`) |
| `openai-version`, `openai-processing-ms` | fixed or empty | not sent |
| `authorization` | the Claude API key | the proxy's own token when proxy auth is on; the provider key comes from pi or `X-Switchboard-Upstream-Api-Key` |

## Follow-ups from this comparison

- #145 (fixed): request text was trimmed, so stop sequences and message whitespace changed. Text
  is now kept as sent; a blank system or developer message is skipped.
- #146 (fixed): fields inside messages were dropped silently. Message and part schemas are now
  strict; `name` and `image_url.detail` are listed drops, logged; the fields an SDK echoes back
  empty are accepted empty and refused when set.
- #147 (fixed): a provider 400 caused by the client's own field answered 502. It is now `400`
  `upstream_invalid_request`: `top_p` on Claude 4.7+, `temperature` with `top_p`, forced
  `tool_choice` on the Claude 5.x models listed above, and a whitespace-only stop (live). pi's drop
  of `temperature` on Claude 4.7+ is now listed (constitution 3.2.0) and logged.
