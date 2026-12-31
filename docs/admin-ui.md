# The admin UI

The admin UI (#367) is a web page for the people who run a pi-switchboard: they sign in with GitHub, and the editors and viewers lists say who may. It is off by default. The `pi-switchboard` server starts it, wherever it runs: the binary, Docker, the npm CLI, or the proxy the pi package starts (which reads the same `proxy-config.json`). The console (`pi-switchboard tui`) ignores it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/admin-ui/overview-dark.png">
  <img alt="The admin UI's Overview page: today's requests, success, fallbacks, cost, cache hit, latency and tokens, traffic over the day, each login's quota windows and the budgets" src="images/admin-ui/overview.png">
</picture>

Signed in, it shows the proxy's requests as they happen, its logins with their quota and routing order, the models and aliases, the stats over a day, a week or 30 days, and the doctor's findings ([The pages](#the-pages)). The screenshots on this page are of 0.12.0 with demo data. An editor also changes what the console changes: the settings, the aliases, and the logins' order, labels and disabling, and ends cooldowns; a viewer only reads ([Changing settings](#changing-settings), [Changing aliases and logins](#changing-aliases-and-logins)). Where the operator has allowed it, an editor can also log a login whose credential has failed in again ([Logging a login in again](#logging-a-login-in-again)).

## What it never does

- **It has its own listener** (`127.0.0.1:4142` by default), apart from the API's. A GitHub session admits to no `/v1` route, and the proxy token admits to no `/admin/` route.
- **It never shows or changes a provider's credentials, and never shows a proxy token after it is made or accepts one typed in.** Provider logins are added in a terminal (`pi auth login`, or the console). The one exception is logging an existing account login in again, which is off unless the operator turns on `adminUi.allowLogin` in the file or its environment variable ([Logging a login in again](#logging-a-login-in-again)). An editor makes a new proxy token from the Settings page, which shows it once, or turns proxy auth off there ([Proxy auth](#changing-settings)).
- **It refuses to start when it would be unsafe or unusable,** and the proxy with it: the log says why ([When it refuses to start](#when-it-refuses-to-start)).

## Setting it up

Sign-in goes through a GitHub App of your own, so every deployment chooses its own people and its own GitHub, including GitHub Enterprise Server. Nothing is shared with this project or anyone else's instance.

### 1. Create a GitHub App

On GitHub, **Settings → Developer settings → GitHub Apps → New GitHub App** (for an organization: the organization's settings, same path). Then:

| Field | Value |
|---|---|
| GitHub App name | Any name; people see it when they first sign in |
| Homepage URL | Any; the admin UI's address will do |
| Callback URL | `<admin UI address>/admin/auth/callback`, such as `http://127.0.0.1:4142/admin/auth/callback`, or `https://switchboard-admin.example.com/admin/auth/callback` behind a reverse proxy |
| Expire user authorization tokens | Either; the admin UI uses the token once, at sign-in, and keeps none |
| Request user authorization (OAuth) during installation | Off |
| Webhook | Off (untick **Active**) |
| Permissions | None, when the lists name only logins. When they name teams: **Organization permissions → Members: Read-only** |
| Where can this GitHub App be installed? | **Only on this account**. For teams, create it under the organization that owns them (or transfer it there: **Advanced → Transfer ownership**), since a private App installs only on its owner |

Create it, note its **Client ID**, and generate a **client secret**.

Logins need nothing more: GitHub says who signed in to any App, installed or not. Teams need the App **installed on each organization those teams belong to** (**Install App** in the App's settings), with Members: Read-only. So a private App under your personal account works for logins but not for an organization's teams; for those, the organization must own the App (or the App must be public).

GitHub answers `404` for a team the App can't see, exactly as for a team the person isn't in, so a missing installation looks like "not in the team": the sign-in is refused, and the log's `Refused sign-in of …` line then names the installation as the likely cause. A team check that fails any other way is logged as `Could not check … counted as not a member`. Either way the person still gets any role their login gives them.

The callback URL must match the admin UI's address exactly: its scheme, host and port. That address is `adminUi.publicUrl`, or `http://<host>:<port>` of the listener when it is unset.

### 2. Choose who may sign in

`adminUi.editors` and `adminUi.viewers` take GitHub logins (`alice`) and teams (`my-org/ops`, the organization and the team's slug), matched without regard to case. Someone on both lists is an editor. Anyone on neither is refused at sign-in.

The role is checked again on every request, against the lists the proxy runs with: change a list and reload or restart, and someone taken off it has no session from their next request, while someone moved to the viewers is a viewer. A role a team gave lasts as long as that team is listed; a change in the team's members on GitHub shows at the member's next sign-in, since the proxy asks GitHub about teams only then. A session lasts 8 hours at most. To end every session at once, change the session key and restart. The lists are checked in order: editors by login, editor teams, viewers by login, viewer teams; GitHub is asked about a team only when no login before it decided, and only an active membership counts (a pending invitation doesn't).

### Owners (recovery)

Owners are the way back in when the lists are wrong. List GitHub logins in `PI_SWITCHBOARD_ADMIN_OWNERS`, separated by commas or spaces, or in the file `PI_SWITCHBOARD_ADMIN_OWNERS_FILE` names (a Docker secret), then restart. An owner is an editor whatever `adminUi.editors` and `viewers` say, so with owners set `adminUi.editors` may be empty. No admin route can add, change or remove an owner; the Settings page shows them as fixed text. Without owners, the last editor can't be removed, and an empty editors list is refused.

### 3. Give it its secrets

Three secrets, each from an environment variable or from a file its `_FILE` variable names (such as a Docker secret; a trailing newline is dropped). Never from `proxy-config.json`.

| Variable | What it is |
|---|---|
| `PI_SWITCHBOARD_GITHUB_CLIENT_ID` | The App's Client ID |
| `PI_SWITCHBOARD_GITHUB_CLIENT_SECRET` | The App's client secret |
| `PI_SWITCHBOARD_ADMIN_SESSION_KEY` | A random key of at least 32 bytes that signs the sign-in and session cookies, such as `openssl rand -base64 48` |

Setting both a variable and its `_FILE` variant is refused, as is an empty or unreadable file.

### 4. Turn it on

In `proxy-config.json`:

```json
{
  "adminUi": {
    "enabled": true,
    "editors": ["alice", "my-org/ops"],
    "viewers": ["bob"]
  }
}
```

Then start `pi-switchboard` and open `http://127.0.0.1:4142/admin/`: it offers the GitHub sign-in, and brings you back to the pages.

If something is in the way:

- **`403` "Not the admin UI address".** The page answers only at its own address. Without `adminUi.publicUrl` that is `http://127.0.0.1:4142`, so `http://localhost:4142`, or an SSH tunnel on another local port, is refused.
- **Signed in, but every control is missing.** You are a viewer. A proxy with viewers and no editor or owner starts, and nobody can change anything from the page: add an editor in the file, then restart.
- **A list can't be edited on the Settings page.** `PI_SWITCHBOARD_ADMIN_EDITORS` or `PI_SWITCHBOARD_ADMIN_VIEWERS` sets it and wins over the file.
- **The proxy exits at once.** The log says why ([When it refuses to start](#when-it-refuses-to-start)).

## Every setting

| Setting | Environment variable | `proxy-config.json` | Default | Takes |
|---|---|---|---|---|
| On or off | `PI_SWITCHBOARD_ADMIN_UI` | `adminUi.enabled` | `false` | `true`, `false` |
| Bind address | `PI_SWITCHBOARD_ADMIN_HOST` | `adminUi.host` | `127.0.0.1` | An address |
| Port | `PI_SWITCHBOARD_ADMIN_PORT` | `adminUi.port` | `4142` | 1–65535 |
| Its address in a browser | `PI_SWITCHBOARD_ADMIN_URL` | `adminUi.publicUrl` | `""`: `http://<host>:<port>` | An `http` or `https` origin, no path |
| GitHub | — | `adminUi.githubUrl` | `https://github.com` | An `https` origin; GitHub Enterprise Server's, whose API is then at `<origin>/api/v3` |
| Editors | `PI_SWITCHBOARD_ADMIN_EDITORS` (comma-separated) | `adminUi.editors` | `[]` | Logins and `org/team` |
| Viewers | `PI_SWITCHBOARD_ADMIN_VIEWERS` (comma-separated) | `adminUi.viewers` | `[]` | Logins and `org/team` |
| [Owners](#owners-recovery) | `PI_SWITCHBOARD_ADMIN_OWNERS`, or `PI_SWITCHBOARD_ADMIN_OWNERS_FILE` | — | none | Logins only, separated by commas or spaces; a team is dropped with a warning |
| Log in again | `PI_SWITCHBOARD_ADMIN_ALLOW_LOGIN` | `adminUi.allowLogin` | `false` | `true`, `false`; read at start or reload, never written from the admin UI |

An environment variable wins over the file. An entry that is no GitHub login or `org/team` is dropped with a warning.

## Beyond this machine

On loopback the admin UI works over plain `http`. Anywhere else it must be served over `https`, normally by a reverse proxy in front of it: set `adminUi.publicUrl` to the `https` address people open, and the App's callback URL to match. The admin UI checks every request's `Host` (and `Origin`, when there is one) against that address, so the reverse proxy must pass the original `Host` on.

In Docker, keep the admin port on the host's loopback and put the reverse proxy there:

```yaml
services:
  pi-switchboard:
    environment:
      PI_SWITCHBOARD_ADMIN_UI: "true"
      PI_SWITCHBOARD_ADMIN_HOST: 0.0.0.0
      PI_SWITCHBOARD_ADMIN_URL: https://switchboard-admin.example.com
      PI_SWITCHBOARD_ADMIN_EDITORS: my-org/ops
      PI_SWITCHBOARD_GITHUB_CLIENT_ID_FILE: /run/secrets/github_client_id
      PI_SWITCHBOARD_GITHUB_CLIENT_SECRET_FILE: /run/secrets/github_client_secret
      PI_SWITCHBOARD_ADMIN_SESSION_KEY_FILE: /run/secrets/admin_session_key
    ports:
      - 127.0.0.1:4142:4142
    secrets: [github_client_id, github_client_secret, admin_session_key]
```

(Inside the container the listener binds `0.0.0.0`, which the `https` address allows; Docker publishes it on the host's loopback only.)

A whole remote deployment (the Compose override, the secrets as Docker secrets, a Caddy or Tailscale address, logins from the shared credential store, and recovery over SSM) is in [Running in Docker](docker.md#a-remote-instance-run-from-the-admin-ui).

## When it refuses to start

With `adminUi.enabled` on, `pi-switchboard` logs each reason at `fatal` and exits with status 1 when:

- sign-in is not configured: a secret above is missing;
- a secret is set twice, empty, or its file can't be read;
- the session key is shorter than 32 bytes;
- nobody may sign in: no owners, editors or viewers are set;
- its address is not `https` and not on loopback;
- it binds beyond loopback without an `https` address;
- its address can't be bound, such as a port already in use.

A reason names the setting to fix, never a secret's value.

## The pages

Every page has the same frame, light or dark as the system prefers:

- **The rail**, on the left (a drawer behind the menu button on a narrow screen), lists the pages by what you do there: Operate, Route, Understand, Setup. Overview and Doctor carry the count of the doctor's errors and warnings (Doctor's red when one is an error), Accounts the count of logins off healthy, and Settings a dot while saved settings wait for a reload.
- **The top bar** shows that the proxy is up and on which port, whether proxy auth is on (a warning when off, an error beyond this machine), the time, and who is signed in, with their role and **Sign out**.
- **Alerts** appear above the page only when something is wrong: proxy auth off beyond this machine, an exposure config that can't be applied, a `models.json` that didn't load, a login whose credential fails, or a provider with no enabled login that works.

| Page | What it is for | Key |
|---|---|---|
| [Overview](#overview) | The state of the proxy at a glance | `1` |
| [Requests](#requests) | What just happened, request by request | `2` |
| [Router](#router) | Aliases, fallback chains, dry runs, cooldowns and models | `3` |
| [Accounts](#accounts) | The logins: status, quota, order, tests | `4` |
| [Stats](#stats) | Usage and cost over time, by model, alias and project; budgets | `5` |
| [Doctor](#doctor) | What needs attention, and the page that fixes it | `6` |
| [Connect](#connect) | Settings to paste into a client | `7` |
| [Activity](#activity) | Who changed what | `8` |
| [Settings](#settings) | `proxy-config.json` as a form | `9` |

`t`, `w` and `a` pick the window (today, the week, 30 days) that Overview, Stats and Doctor share. The single-letter and number keys do nothing while you type in a field. **Ctrl K** (**⌘K** on a Mac) opens the jump palette: type part of a page's or a setting's name, pick with the arrows, and Enter goes there. A setting opens on the Settings page, brought into view and marked.

![The jump palette with "port" typed, listing the settings Port, Unsupported fields and Admin port](images/admin-ui/palette.png)

The address names the page, so it can be bookmarked: `#/accounts`, or closer in with `#/accounts/anthropic-2` (one login), `#/settings/port` (one setting) and `#/requests/outcome=failed` (a filter: `outcome`, `alias`, `model`, `login` or `project`). `/admin/` opens Overview.

### Overview

The picture at the top of this page. For the chosen window:

- **Eight tiles**: requests, success, fallbacks used, estimated cost, cache hit, average time to the first event, average latency and tokens. For today and the week, each shows its change against the average of the same span of the earlier days or weeks the stats file holds.
- **Traffic** over the window, with the p50 and p95 duration of the requests still in memory.
- **Where traffic went**, by outcome, alias, model, login or project. A row opens the page that lists it.
- **Needs attention**: the doctor's errors and warnings.
- **Windows now**: each login's quota windows, with the free share of the fullest.
- **Budget watch**, **Recent changes**, and the proxy's own facts.

With no login yet, it shows the first steps instead.

### Requests

![The Requests page: a table of recent requests with their status, alias, model, login, project, duration and estimated cost](images/admin-ui/requests.png)

Every request as it happens, newest first. `200 fb` marks one a fallback answered. Filter by status (succeeded, with fallback, failed, client left, rejected, or the failure class a failed chat ended on), alias, model, login, project, or a text search. **Export CSV** downloads the rows shown: metadata only, with a cell a spreadsheet would read as a formula prefixed with `'`.

Click a request's time for its detail: each attempt of its route with the model, the login and how it ended, then the tokens, estimated cost, project and reasoning effort.

![A request's detail: attempt 1 on the login anthropic failed with rate_limit, attempt 2 on anthropic-2 served it](images/admin-ui/request-detail.png)

Under the table, while no filter is set, **Proxy log** lists the proxy's own events, such as where it listens and logins added. Requests are held in memory only: a restart forgets them, and message content is never recorded.

### Router

![The Router page: a cooling login with End now, then each alias with its targets, each target's logins and whether routing would call them](images/admin-ui/router.png)

- **Cooldowns**: each cooling or paused login, or cooling model, until when and why, with **End now**.
- **One panel per alias**: its targets in order, its fallback classes, and a dry run that walks every target and login in routing order and marks each eligible, or says why routing passes it over (cooling down, paused, below its reserve, disabled). It ends with the model and login a request would call first. It calls no provider, and assumes credentials resolve. It is read again when an alias or a login's state changes. The built-in `-latest` aliases have a panel too, without **Edit** or **Delete**.
- **Left out**: any target the exposure config hides, and why.
- **Models**: each exposed model's context, reasoning efforts and price.

An editor adds, edits, renames and deletes aliases here ([Changing aliases and logins](#changing-aliases-and-logins)):

![Editing the alias coding: its name, two targets with their effort, and the failures that move a request to the next target](images/admin-ui/router-editor.png)

### Accounts

![The Accounts page: four logins with their status, routing order, quota windows, calls served and tried, and last error](images/admin-ui/accounts.png)

One row per login:

- the status routing sees: failing, paused, in cooldown, below reserve, disabled or healthy;
- its place in its provider's order;
- its quota windows, and when each was read. An API key shows "pay as you go, no usage window";
- its calls served and tried;
- its last error, and its latest test since the proxy started.

Filter by status (**Credential failing**, **Below reserve**, **In cooldown**, which includes paused logins, **Disabled**, **Healthy**), by provider or by text, and sort by a column. **End all cooldowns** shows while any login has one. Spend per login is not here yet ([#515](https://github.com/vx-daniel/pi-switchboard/issues/515)); Overview breaks the window's calls and cost down by login.

A row's **…** menu holds its actions. The login's name opens its drawer:

![A login's drawer on its Routing tab: End now and Pause, the label, the routing switch, its order among its provider's logins, its models and the aliases it is in](images/admin-ui/account-routing.png)

| Tab | Shows |
|---|---|
| Usage | The quota windows and the traffic through this login |
| Limits & quotas | Its [reserve](routing.md#quota), and whether it is below it |
| Health | Whether its credential works, its last failure, its cooldowns, and **Test**: one completion of one token on its cheapest model. With `adminUi.allowLogin` on, **Log in again** too ([Logging a login in again](#logging-a-login-in-again)) |
| Routing | Its label, the switch that takes it out of routing, its order, its models and the aliases it is in |

### Stats

![The Stats page over a week: traffic with its failures, then a table by model with requests, failures, times, cache hit, tokens, fallbacks and cost](images/admin-ui/stats.png)

Today, the week or 30 days: requests and failures over time, failures by class, then **By model** and **By alias** tables. Costs are estimates at list prices, not what a subscription bills.

**Projects & budgets** shows each [project](projects.md)'s spend against its budget. Today's line projects the spend so far to midnight ("on pace for $10.16 of $40.00 today"), and says "too early to project" in the day's first hour. The week and 30 days are rolling windows, so they say what was spent. An editor sets the budgets under it ([Changing budgets](#changing-budgets)):

![Projects and their spend against their budgets, and the budget editor with an amount for today, the week and 30 days per project](images/admin-ui/stats-budgets.png)

### Doctor

![The Doctor page: counts of blocking findings, warnings and advice, then each finding with its recommendation and an Open link](images/admin-ui/doctor.png)

[`pi-switchboard doctor`](configuration.md#checking-the-setup-pi-switchboard-doctor)'s findings on the running proxy, most serious first. **Open** goes to the page that acts on a finding: a failed request's to Requests, filtered to the failures; a login not tested in 7 days to Accounts.

### Connect

![The Connect page: the base URL, every model and alias ID with a copy button, and settings for Zed, Cursor and the OpenAI SDK](images/admin-ui/connect.png)

What a client needs, each with a copy button: the base URL, every exposed model and alias ID, and settings for Zed, Cursor, the OpenAI SDK (Python and JavaScript) and pi's `models.json`. It says whether a token is required, never the token.

The base URL is built from the API listener's address. The proxy knows no public address for its API: a listener on every interface shows the admin page's host, and behind a reverse proxy you use that address instead.

Its last panel, **Logins**, gives the commands that add a login in a terminal on the proxy's machine, which no page here does: `PI_CODING_AGENT_DIR=<the proxy's directory> pi auth login <provider>`, the proxy's console, or `pi auth login` in the Docker container. A login made with `pi auth login` is served after a restart; one made in the proxy's own console, at once. A remote proxy can serve the logins of the [shared credential store](shared-credentials.md) instead.

### Activity

![The Activity page: changes by alice, bob, the console and the pi extension, with the value before and after, one of them refused](images/admin-ui/activity.png)

The changes people made from the admin UI (`admin ui`), the console (`cli`) and the pi extension (`pi`), newest first, for 90 days. A refused write shows as refused, with the reason. **Target** says what the change was on: the setting, alias, login or project, the route of a refused write, or `all` for a reload or a reset. **Older changes** reads further back.

### Settings

![The Settings page: counts of settings off their default and waiting for a restart, a filter box, the section index, and the Server section's rows](images/admin-ui/settings.png)

The settings an editor can change, by section:

| Section | Holds | Applies |
|---|---|---|
| Server | Bind address, host/origin guard, port, max request body, upstream idle timeout, log level | On a reload |
| Features | Remote images, Responses API, docs page, stats, console log file, default reasoning effort, unsupported fields | On a reload |
| Proxy auth | On or off, and a new token | Next request |
| Models | Public model IDs, exposed models, custom model list, provider prefixes | Next request |
| Routing | Quota reserve, login fallback, login order | Next request |
| Admin console | Editors, viewers, and the admin listener's bind address, port and public address. Read-only: whether it is on, login again, the GitHub address and the owners | On a reload |
| Edited elsewhere | Links to the pages that edit aliases, login labels, order and disabling, and budgets | |

A row names the flag and the environment variable that can set it. One that a flag or variable does set is locked, says which, and shows the value that runs. **changed from default** comes with **Default**, which resets the row, and **waiting for reload** marks a value saved but not running yet. **Off default only** keeps the rows changed from their default. At the foot, **Config file** shows the whole file with its secrets masked: `zed`, `lifetime`, `credentialStore` and `usageExport`, which have no row, can be read there.

How changes are saved and applied: [Changing settings](#changing-settings).

### On a phone

<img alt="The Overview page on a narrow screen: the menu button, two tiles to a row, then the traffic panel" src="images/admin-ui/phone.png" width="300">

The rail becomes a drawer behind the menu button, and the tiles and panels stack.

The npm package, the Docker image and the standalone binary all carry the pages. They load nothing from another site: every script, style and font comes from the admin listener itself. The layout follows the redesign mock (`docs/design/admin-ui-mock.html`) and the look the Viaanix One UI kit (`docs/design/viaanix-ui-kit.html`).

## Changing settings

On the Settings page, an editor changes what the console's Settings view changes, and the change is saved to `proxy-config.json` (the path is on the page). A viewer sees the same values without the controls, and the API refuses a viewer's write (`403` `editor_only`).

- **When it applies.** Proxy auth, Models and Routing apply to the next request. Server, Features and Admin console apply on a reload: the page says how many saved settings wait for one, and **Reload now** (an editor's, after a confirm) applies them all at once, in the running process ([Reloading](#reloading)). A restart applies them too.
- **A flag or an environment variable wins.** A setting held by one (`--port`, `PI_SWITCHBOARD_PORT`, …) is marked so: the value saved is used once the flag or variable is gone.
- **What it checks.** Each value is checked as the file is when the proxy loads it: a port out of range, an unknown log level or a reserve above 1 is refused with the reason, and nothing is saved.
- **Listening beyond this machine** with proxy auth off asks first, as the console does: the page asks you to confirm, and only then saves the address.
- **Proxy auth** is the row's own actions. With auth off, **Turn on** makes a token and applies it. With it on, **Generate new token** asks first (the old token stops working at once), saves the new one and applies it to the next request. The new token is shown once, in a dialog with a copy button; closing the dialog forgets it, and no page shows it again. **Turn off** turns auth off, saved, but only while the API listens on this machine, now and in the saved bind address: beyond it the button is disabled and says why. A flag or environment variable that sets the token (`--auth-token`, `PI_SWITCHBOARD_AUTH_TOKEN`) locks the row, since it wins at the next start. A viewer sees on or off only.
- **A config file that can't be read** (or isn't valid JSON) is never written over: the page says what is wrong; fix or remove the file first.
- **The admin UI's own settings** (the Admin console section): the editors and viewers are lists of logins or teams. The last editor can't be removed unless an owner is set (an empty list is refused with no owner), and changing your own entry (your login, or the team that let you sign in) asks to confirm. The listener's bind address, port and address are checked as the listener's start checks them: a value they reject is refused with their text, and a valid one asks to confirm and names the address to open after the reload. When that address changes, change the GitHub App's callback URL to match, or the next sign-in fails. `adminUi.githubUrl` and `adminUi.enabled` are never changed from here: a changed GitHub address lets whoever runs it sign in as anyone, and turning the listener off leaves no way in. `adminUi.allowLogin` is never changed from here either: it is read from the file or the environment only. They are edited in `proxy-config.json`.

Every change is logged under the category `pi-switchboard.admin.audit` (at `info`; turning proxy auth off, at `warning`): who made it (the GitHub login), the setting, and its value before and after, as the Settings view shows them (proxy auth as `on` or `off`).

Every change people make is also kept in `pi-switchboard-activity.sqlite` in the proxy's directory, for 90 days, which `GET /admin/api/activity` reads: changes from the admin UI (the GitHub login), from the terminal console (`console`) and from the pi extension's `/proxy` panel (`pi`), and refused admin writes with the refusal's code. Each entry has when, who, from where (`web`, `console` or `extension`), what, on what, and the value before and after as shown; a token change records `changed` or `off`, never the token. A seeding step that left a login where it was records its result as the reason it was not done. One person's refused writes are kept to 20 a minute, so a client retrying one can't fill the file. Cooldowns that start and end by themselves are not recorded here; ending them by hand is. A file that can't be opened or written (another process holding it for more than 100 ms, say) is a warning in the log, and the change stands.

### Reloading

`POST /admin/api/reload`, editors only, reads `proxy-config.json` again with the flags and environment variables the process started with, and checks it first. A config that can't run changes nothing, and the answer names why: an unreadable or unparsable file (`409` `file_unusable`), proxy auth that can't be applied (`400` `auth_unusable`), an admin UI that is off or can't run with its settings (`400` `admin_ui_off`, `admin_ui_invalid`), or a listener that can't bind its new address (`409` `listen_failed`). When it applies: requests in flight finish on the old config; the next request gets the new one. A listener whose address changed binds the new address first, then the old one stops accepting, and a connection on it ends after its answer. The admin UI's own address can change in a reload too: the answer comes over the old address and names the new one (the page links to it). Requests in flight, cooldowns and the other state in memory carry on; the model registry and the logins' credential watch are not rebuilt. The usage export keeps its settings on a reload that keeps the API address; one that moves it restarts the export with the file's current settings, and until the old address has finished its requests, each usage record is exported twice. Every reload is recorded in the activity record as `reload` with who asked and which settings it applied.

**Reload now** shows only while a setting on the page waits for it. An edit made in the file alone, such as `adminUi.allowLogin`, doesn't bring it up: restart the proxy, or call the route.

## Changing aliases and logins

An editor changes on the Router and Accounts pages what the console's Models and Accounts views change. Each change is saved to `proxy-config.json` and used by the next request, with no restart; each is logged under `pi-switchboard.admin.audit` with who made it, and for an alias or a label its value before and after.

- **Aliases** (Router). **+ New alias**, or **Edit** on a configured alias: its name, its targets in order, and the failures that move a request to the next target. A target is an exposed model, or a family that follows its newest exposed model (or one pinned); its effort is one the model runs at, or the request's own. Renaming keeps the alias's place in the file. **Delete** asks first. The built-in `-latest` aliases can't be changed; a configured alias of the same name replaces one.
- **What the proxy checks.** The editor offers only what the console's does, and the API checks the same: a model that isn't exposed, an effort the model doesn't run at, a pin outside its family, or a name that is a model's ID is refused, and nothing is saved.
- **Logins** (Accounts). In a login's drawer, **End now** ends its cooldowns, and **Pause** holds it for **15 min**, **1 h** or **4 h**, which stops routing from calling it for that time (or until a cooldown it already has ends, if that is later), after which it is routed to again on its own (#432). Routing passes it over for another login of the same model; a model whose only login it is still gets its requests, and an alias moves past it only through its logins, never to another model. The table shows **paused**, until when and by whom; a pause lasts only while the proxy runs, as every cooldown does ([Cooldowns](routing.md#cooldowns)). On the **Routing** tab the **↑** and **↓** arrows move a login earlier or later among its provider's logins, which sets the provider's whole order (#433). The switch **Routed through this login** takes a login out of routing (its credential stays in pi's store) and puts it back; disabling a provider's only enabled login withdraws its models, so it asks first. **Label** sets the note shown beside a login; an empty label removes it. A login has no remove action: the switch is the one way to take it out of routing.
- **Cooldowns.** On Accounts, **End now** in a login's row or drawer ends that login's cooldowns, pauses included, as the console's `c` does for every login; on Router, so does the **End now** of each login listed. **End all cooldowns**, on Accounts, ends every one, pauses included. `DELETE /v1/switchboard/cooldowns` ends every one but an editor's pause.

Logging in and logging out stay in a terminal ([Connect](#connect) gives the commands), with one exception: logging an existing account login in again, when `adminUi.allowLogin` is on ([Logging a login in again](#logging-a-login-in-again)). Nothing else here shows or changes a credential.

## Logging a login in again

A proxy on a remote machine can lose its only working login: its OAuth refresh is refused, every request to that provider fails, and nobody can reach its console from where the operator sits. The admin UI can log that login in again, but only where the operator has turned it on, and it never adds a login.

It is off by default. Turn it on with `adminUi.allowLogin` in `proxy-config.json`, or `PI_SWITCHBOARD_ADMIN_ALLOW_LOGIN`, then restart the proxy (**Reload now** isn't offered for it, [Reloading](#reloading)). No admin route writes it: the Settings page shows it read-only, and a `PUT` of it is refused `400` `not_from_admin_ui`. Signing in to the admin UI never turns it on. A reload that turns it off stops a flow that runs: its prompt is withdrawn, and an answer is refused `403` `login_not_allowed`.

With it on, open the login on Accounts, then **Health**, then **Log in again**:

- **Editors only, and existing account logins only.** Only an editor may start it, and only for a login pi already holds as an account (OAuth) login. Its API key logins are refused (`409` `not_an_account_login`). No new login and no logout is reachable over HTTP.
- **pi runs the flow.** It runs pi's own login flow in the proxy's process, through the code the console's login uses (`src/pi/login-flow.ts`). The page shows pi's sign-in address, device code, choices and progress, and sends back the editor's answers. pi writes the new credential, as it does for any login.
- **A secret stops it.** If pi asks for a secret, such as an API key, the flow is stopped: the admin UI never takes one. Use the console for that.
- **One flow, one owner.** One flow runs at a time (`409` `login_in_progress` for a second one). Only the editor who started it can see its prompts, answer them or cancel it, and it is stopped on its own after 10 minutes. Closing the dialog cancels it. Don't refresh the page while it runs: the dialog can't be opened again, and a new start is refused until the old flow ends.
- **pi decides how it ends.** Cancel, the 10-minute limit and turning the switch off (the reload stops the flow as it commits) only ask pi to stop; the flow keeps its slot until pi's login settles. A login pi stopped ends cancelled, expired or failed with the credential unchanged; once pi has stored the new credential, Cancel is refused (`409` `already_stored`) and the flow ends done. When pi stored the credential but its own model list did not follow (pi's `CredentialSynchronizationError`), the flow still ends done, and says to reload the proxy if the login's models are missing. A reload doesn't rebuild the model registry, so restart it instead.
- **The code is used once.** The code the provider shows, which the editor pastes in, goes to pi once. It is never stored, logged, echoed or recorded. A failure is reported in fixed words, never pi's or the provider's error text, which can quote a token endpoint's answer.
- **Audited.** The start and the end are each logged under `pi-switchboard.admin.audit` and kept in the activity record as `login.signin` (`started`, then how it ended), with the editor's GitHub login. After a login again succeeds, the login's cooldowns end, since its credential is new; an operator's pause stays.

Failing logins are loud even when the switch is off. On Accounts, a login whose credential failed shows as failing, with its last failure and since when. Over every page, an alert names the enabled logins that fail and the providers left with no enabled login that works. When the switch is off, the alert gives the console command that logs the login in again on the proxy's machine:

`PI_SWITCHBOARD_AGENT_DIR=<dir> PI_SWITCHBOARD_ADMIN_UI=false pi-switchboard tui --host 127.0.0.1 --port <a free port>`

Then open Accounts (`2`), select the login, press Enter, and choose Log in again.

The same signals go to the usage export when it is on: a `login.failing` record (severity ERROR) when a login starts failing, and a `login.working` record (INFO) when it works again. A login logged in again while failing sends `login.working` on its first successful request, not on the sign-in ([Usage export](configuration.md#usage-export)).

The case this is for is a proxy on another machine, reached only through the admin UI, whose only login for a provider has stopped working.

## Changing budgets

An editor sets each [project](projects.md)'s budget on the Stats page, under **Budgets**: an amount in US dollars for today, the week and 30 days (`today`, `week` and `all` in the file), with an empty field for none. **Save** replaces the project's budget whole, so a field emptied there removes that window's; **Remove** removes the project's budget; the last row's **Add** adds a project, named as clients send it in `X-Switchboard-Project`. Each change is saved to `budgets` in `proxy-config.json`, shown at once, and logged under `pi-switchboard.admin.audit` with who made it and the budget before and after. Budgets are reported, never enforced.

## How sign-in works

The flow is GitHub's [web application flow for GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), with PKCE ([RFC 7636](https://www.rfc-editor.org/rfc/rfc7636), `S256`):

1. `GET /admin/auth/sign-in` sends the browser to GitHub with a random `state` and a PKCE challenge, and sets a short cookie (10 minutes, path `/admin/auth`) holding the `state` and the verifier, signed with the session key.
2. GitHub sends the browser back to `/admin/auth/callback`. The admin UI checks that the `state` matches its cookie, exchanges the code (with the verifier and the client secret), reads the login and, for each team a list names until one decides, asks whether the login is an active member (`GET /orgs/{org}/teams/{team}/memberships/{login}`), and drops the token.
3. When a list names that login or one of its teams, it sets the session cookie (8 hours, path `/admin`, `HttpOnly`, `SameSite=Lax`, `Secure` over `https`), signed with the session key and holding only a random session ID, the login and its GitHub user ID, the role, the team that gave it (if one did), the sign-in time and the expiry.

`POST /admin/auth/sign-out` clears the session cookie and revokes the session: a copy of the cookie stops working too, and stays refused after a restart, and an open live requests view closes within half a second. The revoked session IDs are kept, until they would have expired, in `pi-switchboard-admin-revoked.json` in the proxy's directory (a session ID opens nothing without the signed cookie). When that file can't be written, the session is still refused at once, but sign-out answers `500` and the page says so, since a restart or a reload would let it in again until it expires. When the file can't be read or is not one at startup or a reload, the proxy logs an error and refuses every session signed in before it started (everyone signs in again), rather than forgetting what was revoked. Sign-in and the callback (not sign-out) allow 20 requests a minute from one address; every response forbids framing, caching and sending a `Referer`; and a request that changes something must carry the admin UI's own `Origin`.

Behind a reverse proxy every request comes from the reverse proxy's address, so everyone shares those 20 a minute. The admin UI doesn't trust `X-Forwarded-For`, which a client can write. Limit per client at the reverse proxy if several people sign in at once.

## The API

Every route under `/admin/api/` needs a session, editor or viewer, and answers `401` `not_signed_in` without one, whatever the path. Every route that writes (`PUT`, `POST`, `DELETE`) is an editor's: a viewer's write is a `403` `editor_only`, and a write without the admin page's `Origin` (from another site) is a `403` too. Each refused write (no session, a viewer's, a foreign `Origin`), and any request for another `Host`, is logged under `pi-switchboard.admin.audit` with the method, the path and why, and the viewer's login when there is one. Only a login's test and logging one in again call a provider or resolve a credential, and no route returns one: the logins are what `/healthz/creds` shows, the models what `GET /v1/switchboard/models` shows, proxy auth is `on` or `off`, and the requests carry no message content. A write refused for its content answers `{ "error": { "code", "message" } }`; one over a config file that can't be read is a `409` `file_unusable`, and one the file didn't take a `500` `not_written`. A foreign `Origin` or `Host` is refused in plain text, before the API; an error no route expects is a `503` `read_failed`.

| Route | Answers |
|---|---|
| `GET /admin/api/session` | `{ "login", "role" }` |
| `GET /admin/api/requests` | The requests the proxy keeps in memory, as the console's Requests view lists them: `requests` (HTTP requests, in flight and answered), `active` and `finished` (the chat requests behind them: model, alias, attempt, outcome; `attempts`, each step of the route with its `model`, `login`, `outcome` (`served`: the model accepted the request, though a stream may fail after; `failed`; `refused`: its credential check refused it and nothing was sent; `skipped`; or `ended`), `failure` class, `at` and `durationMs`, and the served one's `reasoningEffort`; and `usage`, the tokens and estimated cost of its upstream calls) and `events` (where it listens, logins added, …). Never message content; nothing is kept past a restart |
| `GET /admin/api/requests/stream` | The same, as server-sent events: an `event: requests` at once, then again at most twice a second while the requests change, with a comment every 15 seconds |
| `GET /admin/api/accounts` | Each login: its provider (`base`), how pi has it (`type`, `source`, `availableModelCount`), its `label`, its latest `quota`, its `reserve` share (`routing.reserve`, `null` when it keeps none) and whether it is `belowReserve`, its `cooldowns`, its `place` in its provider's routing order, its `traffic` from the requests in memory (`served` and `tried` calls, `lastUsedAt`, `lastFailure` with its class, a credential pi can't resolve included), `null` when none called it, its `lastTest`, and its `credential` (`working`, `failing` or `unknown`, with `lastOk`, `lastFailure` and `failingSince`, from what a request or a test last recorded). A credential check is no call, and an unreachable shared credential store says nothing of a login |
| `GET /admin/api/models` | The exposed `models` and `aliases` (as `GET /v1/switchboard/models`), the `configured` aliases, the built-in `latest` ones, why any is left out (`aliasDiagnostics`, `loginDiagnostics`), the `available` model count, `modelsJsonError`, and the alias editor's `options` (the exposed `models` with the `efforts` each runs at, the `families` with their `members` and `newest`, and the `failures` a fallback may name); `503` `exposure_invalid` when the exposure config can't be applied |
| `GET /admin/api/stats?window=today\|week\|all` | The stats over the window, as `GET /v1/switchboard/usage`, its errors included; `503` while stats are off or the file can't be read |
| `GET /admin/api/doctor?window=today\|week\|all` | The doctor's report on the running proxy, as `pi-switchboard doctor --json`; no login is verified |
| `GET /admin/api/status` | The top bar's and Overview's data: `version`, `address`, `proxyAuth`, `beyondLoopback`, `uptimeMs`, the `exposed` and `available` models, `modelsJsonError`, `cooldowns`, `perMinute` (chat requests a minute over the last half hour, oldest first) with `saturated`, `todayCostUsd` (`null` while stats are off), `session`'s route totals since the start, and `logins`: `allowLogin`, the console's `howTo` and `command` for logging a login in again, the `failing` logins (each with its `reason`) and `providersDown` |
| `GET /admin/api/settings` | The config file's `path`, a `fileProblem` that stops writes (or `null`), and each setting: `key`, `label`, `section`, `help`, the `saved` and `running` values as shown, the `override` that holds it, when it `applies` (`live` or `restart`), the `value` an editor changes (`null` for proxy auth), its `source` (`flag` or `env`, named in `override`; `file` when the file names it; `default` when it leaves it out), its `defaultValue`, whether the value is `atDefault`, the `env` var and the `flag` that set it (each `null` when none does), and its `input` (`text`, `int` with `min`/`max`, `switch`, `choice`, `many`, `prefixes` or `shares` with their `options`, `logins`, the editors' and viewers' lists, or `token`, which is proxy auth: `beyondLoopback` says whether turning it off is refused); `pendingRestart`, the count saved but not running; `adminEnabled`, `githubUrl`, `allowLogin` and `owners`, read-only (the page shows them, the config file changes them); and `configFile`, every field of the file as the proxy reads it, its secrets masked: the token, the usage export's header values (names kept) and its endpoint's query (`null` without a usable file) |
| `PUT /admin/api/settings/{key}` | Editors only: `{ "value", "confirm"? }` saves one setting and answers as `GET /admin/api/settings`; a reset sends the setting's `defaultValue`, and is logged like any change. A reset writes today's default into the file: if a later release changes that default, the setting keeps the value it was reset to. Refused with `400` `invalid_value` (the reason), `400` `confirm_required` (beyond loopback with proxy auth off, your own entry in the editors or viewers, or the admin listener's address; send `"confirm": true`), `400` `last_editor` (it would leave no editor and no owner), `400` `not_from_admin_ui` (a setting only the file changes), `400` `invalid_body`, `400` `use_token_route` (`authToken`: the proxy token has its own routes below), `403` `editor_only`, `404` `unknown_setting`, `409` `set_by_override` (a flag or env var sets it and wins over the file; the message names it), `409` `file_unusable`, or `500` `not_written` |
| `POST /admin/api/proxy-token` | Editors only: makes a new proxy token with the console's generator, saves it as `authToken` and applies it to the API listener's proxy auth at once: a request with the old token gets `401` from then on. Answers `{ "token" }`, once; every admin answer is `no-store`. Refused with `409` `set_by_override` (`--auth-token` or `PI_SWITCHBOARD_AUTH_TOKEN` sets it), `409` `file_unusable`, `500` `not_written` (nothing changed: the old token keeps working) or `403` `editor_only`. Audited as `authToken` changed, never by value |
| `POST /admin/api/reload` | Editors only: reloads the proxy in place from `proxy-config.json` (see [Reloading](#reloading)). Answers `{ "reloaded": true, "applied", "adminAddress" }`: the settings it applied, and where the admin UI is now. Refused with `409` `file_unusable` or `listen_failed`, `400` `auth_unusable`, `admin_ui_off` or `admin_ui_invalid`, and nothing changes; `503` `reload_unavailable` when the admin app has no proxy to reload |
| `DELETE /admin/api/proxy-token` | Editors only: turns proxy auth off, saved, and applies it at once. Answers `{ "proxyAuth": "off" }`. Refused with `409` `auth_required_beyond_loopback` while the API listener binds beyond this machine, or the config file saves a bind address beyond it for the next start (`isLoopbackHost` on each), `409` `set_by_override`, `409` `file_unusable`, `500` `not_written` or `403` `editor_only`. Audited as `authToken` off |
| `PUT /admin/api/aliases/{name}` | `{ "targets": [{ "model", "reasoningEffort"? } \| { "family", "pin"?, "reasoningEffort"? }], "fallbackOn": […], "previousName"? }` saves an alias (renaming `previousName`) and answers as `GET /admin/api/models`. Refused with `400` `invalid_body`, `invalid_name` or `invalid_target` (the reason), `409` `name_taken`, or `503` `exposure_invalid` |
| `DELETE /admin/api/aliases/{name}` | Deletes a configured alias and answers as `GET /admin/api/models`; `404` `unknown_alias` |
| `GET /admin/api/aliases/{name}/dry-run` | The alias's dry run, calling no provider: `next` (the model and login a request would call first, or `null`), and `targets`, each exposed target's `position`, `model`, `reasoningEffort` and `rows`, its logins in routing order, each with `eligible` and, when skipped, `reason` (a cooldown's class, `paused`, `quota` or `disabled`) and `until` (Unix seconds, for a cooldown or a pause); `leftOut` says why a configured target is left out. It assumes credentials resolve. `404` `unknown_alias`, `503` `exposure_invalid` |
| `PUT /admin/api/providers/{provider}/order` | `{ "order": ["login", …] }`, every login of the provider (`groq`) once, first called first, sets `routing.logins.order` for it and answers as `GET /admin/api/accounts`. Refused with `400` `invalid_body`, `400` `invalid_order` (a login of another provider, one listed twice, or one left out) or `404` `unknown_provider` |
| `PUT /admin/api/logins/{login}/disabled` | `{ "disabled", "confirm"? }` disables or enables the login and answers as `GET /admin/api/accounts`; `400` `confirm_required` for the provider's only enabled login (send `"confirm": true`), `404` `unknown_login` |
| `PUT /admin/api/logins/{login}/label` | `{ "label" }` sets the login's label, or removes it when empty, and answers as `GET /admin/api/accounts`; `404` `unknown_login` |
| `POST /admin/api/logins/{login}/login-again` | Editors only, and only with `adminUi.allowLogin` on: starts logging an existing account login in again, and answers the flow (`state`, pi's sign-in `authUrl` and `deviceCode` when it has them, `info`, `progress` and the `prompt` to answer, if any). Refused with `403` `login_not_allowed` (the switch is off; the message gives the console command), `404` `unknown_login`, `409` `not_an_account_login` (an API key login) or `409` `login_in_progress` (a flow runs, yours included; the message names who started it) |
| `GET /admin/api/login-again` | `{ "flow", "busy" }`: the flow this editor started, kept for 10 minutes after it ends (`null` otherwise), and, in `busy`, another editor's running flow, its `login`, `operator` and `expiresAt`, or `null`. Never the code or a secret |
| `POST /admin/api/login-again/answer` | Editors only: `{ "flow", "prompt", "value" }` answers a prompt of a flow the editor started, and answers the flow. Refused with `403` `login_not_allowed`, `404` `unknown_flow`, `403` `not_your_flow`, `409` `flow_ended`, `409` `no_such_prompt`, `409` `invalid_choice` or `400` `invalid_body` |
| `DELETE /admin/api/login-again/{flow}` | Editors only: asks pi to stop the flow the editor started, and answers the flow, still `running` with `stopping: true`; it becomes `cancelled` once pi has stopped. Refused with `404` `unknown_flow`, `403` `not_your_flow`, `409` `flow_ended` or `409` `already_stored` |
| `POST /admin/api/logins/{login}/test` | Tests the login with one completion of one token on its cheapest exposed model (or, when it exposes none, its cheapest available one), as a request is served, and answers `{ "testedAt", "ok", "failure", "code", "durationMs", "model", "exposed" }`: whether it answered, the failure class (`auth`, `rate_limit`, …) and error code, the time taken, the model, and whether a client could name that model. A pass marks the credential working and an `auth` failure marks it failing, as a request does. Never the reply or a credential. The test refreshes the login's quota windows, as a request does, and is recorded in the activity record. At most once a minute per login: `429` `test_too_soon` with `Retry-After`; `404` `unknown_login`, `409` `no_model` for a login with no model available, `503` `proxy_stopping` while the proxy stops. The result is kept in memory, so a restart forgets it (the activity record keeps it) |
| `POST /admin/api/logins/{login}/pause` | `{ "minutes": 15 \| 60 \| 240 }` pauses the login for that long (#432), or until a cooldown it already has ends if that is later, ending by itself at its time, and answers as `GET /admin/api/accounts`. Refused with `400` `invalid_duration` for any other length, `400` `invalid_body` for a body that isn't that, or `404` `unknown_login`. Recorded in the activity record as `login.pause`, with its end time |
| `DELETE /admin/api/cooldowns?provider=&model=` | Ends the cooldowns of a login, of a model, or every one, and answers `{ "ended": […] }`; `404` `unknown_login` or `unknown_model` for a name nothing is known by |
| `GET /admin/api/budgets` | `{ "budgets" }`: each project's budget per window, as `proxy-config.json` holds it |
| `PUT /admin/api/budgets/{project}` | `{ "today"?, "week"?, "all"? }`, each in US dollars above 0, replaces the project's budget (URL-encode the project: it may hold `/`) and answers as `GET /admin/api/budgets`; no window removes it. Refused with `400` `invalid_body` or `invalid_project` |
| `DELETE /admin/api/budgets/{project}` | Removes the project's budget and answers as `GET /admin/api/budgets`; `400` `invalid_project` |
| `GET /admin/api/activity?before=&limit=` | The record of changes, newest first: `{ "entries": [{ "id", "at", "actor", "surface", "action", "target", "before", "after", "refused" }], "next" }`. `limit` is 1 to 200 (default 50); `before` is the `next` of the page before, which is `null` on the last page. Refused with `400` `invalid_query` |
| `GET /admin/api/overview?window=today\|week\|all` | The Overview's figures: `stats` (`ok`, `off`, `missing` or `unreadable`), `now` and `earlier` (the average of the same span of the earlier days or weeks, `null` when none had a request) each with `requests`, `failed`, `fallbacks`, tokens, `costUsd`, `averageMs`, `averageFirstEventMs`, `successRate`, `fallbackRate` and `cacheHitRate`; `earlierWindows`; `outcomes` (requests by how they ended); `logins` (each login's `attempts`, `failures`, `fallbacks`, tokens and `costUsd` in the window, most attempts first; a login can show 0 attempts with a cost when a call's usage was recorded in the minute after it, across the window's start); and `latency` (`p50Ms`, `p95Ms` and `count` over the finished requests in memory, or `null`). `400` `invalid_window` for another window |

A `window` other than `today`, `week` or `all` is a `400`.
