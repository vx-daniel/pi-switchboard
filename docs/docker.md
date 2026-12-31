# Running pi-switchboard in Docker

The image runs the proxy headless, with its own pi login in a volume. You need Docker and nothing else: pi is in the image, and so is the proxy's Node runtime.

## The image

| | |
|---|---|
| **Docker Hub** | [`vxdaniel/pi-switchboard:<version>`](https://hub.docker.com/r/vxdaniel/pi-switchboard) |
| **GHCR** | `ghcr.io/vx-daniel/pi-switchboard:<version>`, the same image, free of Docker Hub's pull limit (100 anonymous pulls per 6 hours per IP address) |
| **Tags** | One per release, the version alone: `0.4.0`. There is no `latest`, and a published tag is never overwritten, so a version always means the same image. The versions are the [releases](https://github.com/vx-daniel/pi-switchboard/releases) |
| **Platforms** | `linux/amd64` and `linux/arm64`, about 96 MB compressed each |
| **Base** | `node:24` (Debian bookworm, slim), pinned by digest in the [`Dockerfile`](../Dockerfile), so a rebuild can't change the runtime silently |
| **Runs as** | `node`, UID 1000; everything outside the login volume is owned by root and read-only to it |
| **Listens on** | `0.0.0.0:4141` inside the container (`PI_SWITCHBOARD_HOST`, `PI_SWITCHBOARD_PORT`) |
| **Keeps its state in** | `/home/node/.pi/agent` (`PI_SWITCHBOARD_AGENT_DIR`, and `PI_CODING_AGENT_DIR` for the `pi` login command): the proxy's login, `proxy-config.json`, the stats and activity files, and the rest of [its files](configuration.md#where-the-files-are) |
| **Labels** | The OCI `org.opencontainers.image.*` labels: source, version, the commit it was built from, license |

Each image is built from its release tag by the release workflow ([`image.yml`](../.github/workflows/image.yml)), and its index carries buildx's build provenance attestations. `docker buildx imagetools inspect vxdaniel/pi-switchboard:<version>` shows the platforms and the digest.

## Quick start with Compose

[`compose.yaml`](../compose.yaml) runs the image with the hardening below and a named volume for the login. You don't need a checkout of the repository; the release's own copy will do:

```bash
version=<version>   # a release, such as 0.4.0
curl -LO "https://raw.githubusercontent.com/vx-daniel/pi-switchboard/pi-switchboard-v$version/compose.yaml"
export PI_SWITCHBOARD_VERSION="$version"
export PI_SWITCHBOARD_AUTH_TOKEN="$(openssl rand -hex 32)"   # keep it: clients send it
docker compose pull

# Log in through pi, in the container: enter /login inside pi, then exit pi.
docker compose run --rm --no-deps --entrypoint pi proxy --no-session --no-tools --no-extensions --offline

docker compose up --wait
curl -H "Authorization: Bearer $PI_SWITCHBOARD_AUTH_TOKEN" http://127.0.0.1:4141/v1/models
```

Pull before the first `up`. Compose builds the image when it can't find it, and without a checkout there is no `Dockerfile` to build from. In a checkout, `docker compose build` builds it from source instead, tagged `local` while `PI_SWITCHBOARD_VERSION` is unset.

## Without Compose

The same, with `docker run` and the flags `compose.yaml` sets:

```bash
image=vxdaniel/pi-switchboard:<version>
docker volume create pi-agent

# Log in.
docker run --rm -it -v pi-agent:/home/node/.pi/agent --entrypoint pi "$image" \
  --no-session --no-tools --no-extensions --offline

# Run the proxy.
docker run -d --name pi-switchboard --init --stop-timeout 30 \
  -e PI_SWITCHBOARD_AUTH_TOKEN="$PI_SWITCHBOARD_AUTH_TOKEN" \
  -p 127.0.0.1:4141:4141 \
  -v pi-agent:/home/node/.pi/agent \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  "$image"
```

`--stop-timeout 30` (Compose: `stop_grace_period: 30s`) gives the proxy time to stop. Requests in flight get up to 10 s. Then the proxy ends any still running, cancels any credential lookup that hasn't started a token refresh (one waiting on `auth.json`'s lock included, such as behind a `pi` login on the same volume), and saves a refresh pi has already started (up to 15 s) before it exits. With Docker's default of 10 s, a stop during a refresh can kill it after the provider spent the old refresh token and before the new one was saved, and the login then needs signing in again. A second `SIGTERM` or `SIGINT` exits at once, even with a refresh in flight.

`docker run --rm "$image" --version` prints the version and needs no token, and so does `--help`.

## Logging in

pi runs the login, in the container, and stores it in the volume. In pi, `/login` lists the providers.

- **A browser login** (an Anthropic or ChatGPT subscription) opens a URL to sign in. The container publishes no port for the login's callback, so when the browser ends on a `localhost` page that doesn't load, copy that whole URL, or the code it shows, and paste it into pi.
- **An API key** login asks for the key.
- `fd` and `ripgrep` warnings are expected: pi is there to log in, not to run tools.
- **Stop the proxy before logging in again with pi's `/login`** in a `run` container (`docker compose stop`), and start it after. The proxy's own console, `exec`'d into the running container, is safe beside it: pi locks `auth.json`, so the two don't race ([Logins in the volume](#logins-on-a-remote-instance)).
- **Never seed the volume with a copy of a host `auth.json`.** Refreshing a login rotates its refresh token, and the other copy then stops working.
- **Several logins per provider** ([`anthropic-2`](logins.md)) are made in the proxy's console, not by pi's own `/login`: open one inside the running container ([Logins on a remote instance](#logins-on-a-remote-instance)).
- **With the [shared credential store](shared-credentials.md#in-docker) on**, logins live in a DynamoDB table, not the volume: set `PI_CODING_AGENT_DIR` to another directory (the proxy refuses to start from pi's own), and sign in through the proxy's console instead of pi.

## The token is required

The image listens on every interface inside the container, so it refuses to start without a token and exits with status `64`, saying why. The token is a secret of your own that protects the proxy; it is not a provider key. Every route but `/healthz`, the OpenAPI document and the docs page needs it ([Proxy authentication](configuration.md#proxy-authentication)). It comes from one of two places:

- **`PI_SWITCHBOARD_AUTH_TOKEN`**, as the quick start sets it. The variable wins over the config file, so the admin UI shows proxy auth locked to it and can't change it.
- **`authToken` in the volume's `proxy-config.json`**, when the variable is unset. This is the file the admin UI's **Generate new token** writes, so a deployment that rotates its token from the web leaves the variable unset. `compose.yaml` passes the variable through only when it is set.

A variable that is set but empty is refused too: unset it to use the file. To move an instance from the variable to the file, put a token in the file first, then start without the variable. The console can make one in the volume:

```bash
docker compose stop proxy
docker compose run --rm --no-deps -it --entrypoint node proxy dist/index.mjs tui   # p, generate a token; q
unset PI_SWITCHBOARD_AUTH_TOKEN   # and remove it from .env, if it is there
docker compose up -d
```

Clients then use the token the console showed, until an editor generates a new one on the Settings page.

## Configuration

Everything the [configuration reference](configuration.md#every-setting) lists works in the container. There are two ways to set it:

- **`proxy-config.json` in the volume**, as on a host. Write it from the host while the proxy runs, as the `node` user the proxy reads it as:

  ```bash
  docker compose exec -T proxy sh -c 'cat > /home/node/.pi/agent/proxy-config.json' < proxy-config.json
  ```

  Exposure, aliases and routing apply from the next request. Every other setting (the docs page, the Responses API, remote images, stats, the body size limit, the upstream timeout, the log level, the default reasoning effort, unsupported fields, the host/origin guard) applies at the next start: `docker compose restart`. With [the admin UI](admin-ui.md#changing-settings) on, its Settings page writes the same file, and **Reload now** applies it without a restart.
- **Environment variables.** `compose.yaml` passes four through, and only when they are set, so the file's values apply otherwise: `PI_SWITCHBOARD_LOG_LEVEL`, `PI_SWITCHBOARD_LOG_FORMAT`, `PI_SWITCHBOARD_UPSTREAM_TIMEOUT_MS` and `TZ`. For any other, add it in a `compose.override.yaml` beside `compose.yaml`, which Compose reads as well:

  ```yaml
  services:
    proxy:
      environment:
        PI_SWITCHBOARD_DOCS_UI: 'true'
        PI_SWITCHBOARD_RESPONSES_API: 'true'
  ```

  With `docker run`, pass it with `-e`. A switch takes `true` or `false`; anything else counts as `false`.

`PI_SWITCHBOARD_HOST` and `PI_SWITCHBOARD_PORT` are set by the image; leave them, and choose the published port instead (below).

## Ports and exposure

Compose publishes the port on `127.0.0.1` only, so the proxy is reachable from this machine alone. `PI_SWITCHBOARD_PUBLISH_PORT` changes the host port (default `4141`).

To reach it from other machines, publish it on another address, and put it behind a reverse proxy with TLS: clients send the bearer token on every request, and it must not cross a network in the clear. Two things a reverse proxy in front of it needs:

- **No response buffering** on `/v1/chat/completions` and `/v1/responses`, or a streamed answer arrives all at once at the end (nginx: `proxy_buffering off`).
- **A long enough read timeout.** A stream sends nothing, headers included, until the provider accepts the request ([API compatibility](api.md#api-compatibility)); the proxy waits up to its upstream idle timeout (120 s by default) for that.

## A remote instance, run from the admin UI

On a server you don't sit at (an EC2 instance, a VM), the proxy runs in this image and people operate it from the [admin UI](admin-ui.md) in a browser, signing in with GitHub. This section brings one up end to end. It assumes the [quick start](#quick-start-with-compose) has been done on the server, except its login step, which [Logins on a remote instance](#logins-on-a-remote-instance) replaces.

### 1. The GitHub App

Create a GitHub App of your own as [The admin UI → Create a GitHub App](admin-ui.md#1-create-a-github-app) says. Its **callback URL** is the admin UI's public address followed by `/admin/auth/callback`, the route that finishes a sign-in:

```text
https://switchboard-admin.example.com/admin/auth/callback
```

The scheme, host and port must match `PI_SWITCHBOARD_ADMIN_URL` (below) exactly. Note the App's **Client ID** and generate a **client secret**.

### 2. The secrets, as Docker secrets

The admin UI reads three secrets, each from its environment variable or from the file its `_FILE` variable names; setting both is refused, and so is an empty or unreadable file. A trailing newline is dropped. Keep them in files beside `compose.yaml`, out of the Compose file and out of `proxy-config.json`:

```bash
mkdir -m 700 secrets
printf '%s' '<Client ID>' > secrets/github_client_id
printf '%s' '<client secret>' > secrets/github_client_secret
openssl rand -base64 48 > secrets/admin_session_key     # at least 32 bytes
chmod 600 secrets/*
```

The container's `node` user (UID 1000) must be able to read each file. If it can't, the proxy refuses to start and logs `…_FILE cannot be read (EACCES)`. How Compose sets a file secret's owner and mode was not checked here: run `docker compose exec proxy cat /run/secrets/github_client_id` once to confirm, and adjust the file's owner (`chown 1000`) if it fails.

### 3. The Compose override

Put the admin UI's settings, the secrets and a reverse proxy for TLS in a `compose.override.yaml` beside `compose.yaml` (Compose reads both):

```yaml
services:
  proxy:
    restart: unless-stopped
    environment:
      PI_SWITCHBOARD_ADMIN_UI: 'true'
      # Inside the container the admin listener binds every interface; only the reverse proxy
      # reaches it, over the Compose network. No `ports` entry for it.
      PI_SWITCHBOARD_ADMIN_HOST: 0.0.0.0
      PI_SWITCHBOARD_ADMIN_URL: https://switchboard-admin.example.com
      # GitHub logins, separated by commas or spaces: owners are always editors, and the way back in.
      PI_SWITCHBOARD_ADMIN_OWNERS: alice
      PI_SWITCHBOARD_GITHUB_CLIENT_ID_FILE: /run/secrets/github_client_id
      PI_SWITCHBOARD_GITHUB_CLIENT_SECRET_FILE: /run/secrets/github_client_secret
      PI_SWITCHBOARD_ADMIN_SESSION_KEY_FILE: /run/secrets/admin_session_key
    secrets: [github_client_id, github_client_secret, admin_session_key]

  caddy:
    image: caddy:2
    restart: unless-stopped
    depends_on: [proxy]
    ports: ['80:80', '443:443']
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data

secrets:
  github_client_id:
    file: ./secrets/github_client_id
  github_client_secret:
    file: ./secrets/github_client_secret
  admin_session_key:
    file: ./secrets/admin_session_key

volumes:
  caddy-data:
```

And the `Caddyfile` beside it. Caddy gets a certificate for each name from Let's Encrypt, so both names must resolve to the server and ports 80 and 443 must reach it:

```text
switchboard-admin.example.com {
	reverse_proxy proxy:4142
}

# Optional: the API itself, for clients beyond this machine. Leave it out to keep the API on the
# server's loopback (compose.yaml publishes 4141 on 127.0.0.1 only).
switchboard.example.com {
	reverse_proxy proxy:4141 {
		flush_interval -1
	}
}
```

The admin UI checks the `Host` of each request against `PI_SWITCHBOARD_ADMIN_URL`, so the reverse proxy must pass the browser's `Host` on. Caddy's behaviour here was not tested in this repository: if every page says the host is not allowed, check the `Host` the proxy receives. `flush_interval -1` sends a streamed API answer as it comes ([Ports and exposure](#ports-and-exposure)). The `caddy:2` image, its syntax and Let's Encrypt are Caddy's; see [caddyserver.com](https://caddyserver.com/docs/).

**Tailscale instead of a public name.** On a tailnet, leave Caddy out, publish the admin port on the host's loopback (`ports: ['127.0.0.1:4142:4142']` under `proxy`), and give it an `https` address on the tailnet with `tailscale serve`. That address is then `PI_SWITCHBOARD_ADMIN_URL`, and the base of the App's callback URL. This setup has not been tested here, and the exact `tailscale serve` command depends on the Tailscale version; see Tailscale's documentation.

**Never plain `http` beyond loopback.** The proxy refuses to start, and logs why at `fatal`, when the admin UI's address is `http` on another host, or when its listener binds beyond loopback without an `https` address. The rules, in `adminUiProblems` (`src/config/admin.ts`):

> the admin UI's address … is not https: beyond this machine, serve it over https (set adminUi.publicUrl) or keep it on loopback
>
> the admin listener binds …, beyond this machine, without an https address

The same check refuses a start when nobody may sign in (no owners, editors or viewers are set), or when a secret is missing, unreadable or set twice. [When it refuses to start](admin-ui.md#when-it-refuses-to-start) lists them all.

### 4. Start it and sign in

```bash
docker compose up -d --wait
docker compose logs --tail 100 proxy    # the log says why a start was refused
```

Open `https://switchboard-admin.example.com/admin/`, sign in with GitHub as an owner, and you are an editor. From there:

- **Who else may sign in.** Add GitHub logins and `org/team` names to the editors and viewers on the Settings page, under Admin console, then **Reload now** ([Changing settings](admin-ui.md#changing-settings)). Set them on the page rather than with `PI_SWITCHBOARD_ADMIN_EDITORS` and `_VIEWERS`: an environment variable wins over the file, and a setting an env var holds is locked on the page. Owners are the exception on purpose: only the environment sets them, and no page can change them ([Owners](admin-ui.md#owners-recovery)).
- **Settings that wait for a restart** (the bind address, port, the Responses API, the docs page, …) apply with **Reload now** too, in the running process, without restarting the container.
- **The proxy token.** Leave `PI_SWITCHBOARD_AUTH_TOKEN` unset and keep the token in the volume's `proxy-config.json` ([The token is required](#the-token-is-required) shows how to move it there). An editor then rotates it with **Generate new token** on the Settings page: the new one is shown once, and the old one stops working at once. **Turn off** stays refused, because the container listens beyond loopback. With the variable set, the page shows proxy auth locked to it, both actions answer `409` `set_by_override` ([Proxy auth](admin-ui.md#changing-settings)), and the token changes only in the environment Compose reads, then `docker compose up -d`.

### Logins on a remote instance

The admin UI never adds a provider login or shows its credential; with `adminUi.allowLogin` on, an editor can log an existing account login in again ([Logging a login in again](admin-ui.md#logging-a-login-in-again)). A remote instance gets its logins one of two ways.

- **The shared credential store (recommended).** The instance serves the logins of a DynamoDB table that other proxies share ([Sharing logins across proxies](shared-credentials.md)). Sign in once on another proxy of the same pool, with `pi-switchboard tui` and `n`; the remote instance then serves the login without a restart. On the remote instance:
  - a `credentialStore` section in its `proxy-config.json`, with the same `table`, `region` and `pool` as the proxy you sign in on, and its own `label` ([Turning it on](shared-credentials.md#turning-it-on)). Write the file as [Configuration](#configuration) describes;
  - `PI_CODING_AGENT_DIR: /tmp/pi-unused` under `environment` in the override, since the proxy refuses to start with the store on from pi's own directory, which the image points pi at ([In Docker](shared-credentials.md#in-docker));
  - AWS credentials: the instance role on EC2, or the usual `AWS_*` variables under `environment`, with the table's [IAM policy](shared-credentials.md#what-you-need).

  Restart the container after adding the section, since `credentialStore` is read at startup.
- **Logins in the volume.** Sign in with pi's own `/login` in a stopped container, as in the [quick start](#logging-in), or sign in with the proxy's console while the proxy runs: pi locks `auth.json`, so the console and the proxy share it safely (the stop rule is for a `run` container and pi's `/login`). The console is a second proxy in the same container, so give it its own port and a terminal:

  ```bash
  docker compose exec -it proxy node dist/index.mjs tui --port 4143
  ```

  Press `n` to log in, and `q` to quit. Quitting stops only that console's proxy: the container's proxy keeps running. Then `docker compose restart proxy`, so it registers the stored logins at startup.

### Emergency access over SSM

When the admin UI can't be reached (a wrong setting, a lost owner, a refused start), work on the server itself. On EC2 without SSH, AWS Systems Manager opens a shell with `aws ssm start-session --target <instance-id>` (AWS's command; the instance needs the SSM agent and an instance profile that allows it). Then, in the directory that holds `compose.yaml` (with `sudo` if your user isn't in the `docker` group):

| To | Run |
|---|---|
| See whether it runs, and why not | `docker compose ps`, then `docker compose logs --tail 100 proxy`: a refused start logs each reason at `fatal` |
| Check the setup | `docker compose exec proxy node dist/index.mjs doctor` while it runs; `docker compose run --rm --no-deps proxy doctor` while it is stopped. Add `--verify` to resolve each login |
| Use the console | `docker compose exec -it proxy node dist/index.mjs tui --port 4143` while it runs; `docker compose run --rm --no-deps -it proxy tui --port 4143` while it is stopped. Quitting (`q`) stops only the console's proxy |
| Read `proxy-config.json` | `docker compose exec -T proxy cat /home/node/.pi/agent/proxy-config.json > proxy-config.json` (stopped: `docker compose run --rm --no-deps -T --entrypoint cat proxy /home/node/.pi/agent/proxy-config.json > proxy-config.json`) |
| Write it back, edited | `docker compose exec -T proxy sh -c 'cat > /home/node/.pi/agent/proxy-config.json' < proxy-config.json` (stopped: `docker compose run --rm --no-deps -T --entrypoint sh proxy -c 'cat > /home/node/.pi/agent/proxy-config.json' < proxy-config.json`). The image has no editor: edit the copy on the host |
| Get back in when the lists are wrong | Put your GitHub login in `PI_SWITCHBOARD_ADMIN_OWNERS` in `compose.override.yaml`, then `docker compose up -d` |
| Sign everyone out | Write a new key into `secrets/admin_session_key` in place (`openssl rand -base64 48 > secrets/admin_session_key`, not `mv`, so the bind mount keeps pointing at the file), then `docker compose restart proxy`: the proxy reads the key when it starts, and `up -d` does not recreate the container for a changed file |
| Restart | `docker compose restart proxy` keeps the container and its environment; after a change to `compose.override.yaml` or `.env`, `docker compose up -d` recreates it with the change. A secret's file is mounted, and `up -d` does not notice a change to its contents: `docker compose restart proxy` after writing it in place |

The `run` commands start a second container from the same service, on the same volume, and publish no port. Stop the proxy first when you change `proxy-config.json` or the logins, so two writers don't race. `docker compose run` goes through the image's entrypoint, which still needs a token, from the environment or the volume's `proxy-config.json`. `--entrypoint` skips the entrypoint's check, not the proxy's own.

## Logs, health and usage

- **Logs** go to the container's output, as JSON lines (the default with no terminal): `docker compose logs -f`. `PI_SWITCHBOARD_LOG_FORMAT=pretty` makes them readable directly; `TZ` sets the time zone of the pretty timestamps. What is logged: [Logging](configuration.md#logging).
- **Health.** The image's healthcheck asks `GET /healthz` every 30 seconds, which needs no token, so the container is healthy as soon as the proxy listens, before any login. `GET /healthz/creds?verify=true` with the token checks the login itself ([Health checks](api.md#health-checks)).
- **The admin UI** shows the proxy in a browser: requests as they happen, logins and their quota, stats and the doctor's findings. It is off until you set it up ([A remote instance, run from the admin UI](#a-remote-instance-run-from-the-admin-ui); on this machine alone, [Setting it up](admin-ui.md#setting-it-up)). Without it, the rest of this list is how you watch the container.
- **Usage.** The proxy keeps its stats file in the volume; `GET /v1/switchboard/usage` reads it, as the console's Stats view does on a host ([Usage over HTTP](api.md#usage-over-http)).
- **The console** opens inside the running container, but it is a second proxy with its own port: it shows the shared stats, logins and settings, not the container's live requests ([Logins on a remote instance](#logins-on-a-remote-instance)).
- **Checking the setup.** `docker compose exec proxy node dist/index.mjs doctor` runs [`pi-switchboard doctor`](configuration.md#checking-the-setup-pi-switchboard-doctor) in the running container, with the proxy's environment: the config, the login and the prompt cache, with what to change.

## Hardening

`compose.yaml` runs the container with:

- a read-only root filesystem, and `/tmp` as a tmpfs;
- every Linux capability dropped, and `no-new-privileges`;
- `init`, so signals reach the proxy and child processes are reaped;
- the `node` user (UID 1000); the volume is the only place it writes.

## Upgrading

Releases never replace a tag, so an upgrade is a new version:

```bash
export PI_SWITCHBOARD_VERSION=<new version>
docker compose pull
docker compose up -d --wait
```

The login, `proxy-config.json` and the stats stay in the volume. `docker compose down` keeps the volume; `down -v` deletes it, and the login with it.

An existing login volume from an earlier deployment works unchanged when it was mounted at the same path for the same UID: declare it in `compose.yaml` as an `external` volume under its name.

A volume made by an image before #408 is open to other users (mode `755`), and the proxy says so in a warning at every start. Narrow it once: `docker compose exec proxy chmod 700 /home/node/.pi/agent`. A new volume is `700` already.

## When it doesn't start

| Symptom | Cause |
|---|---|
| Exits at once with status `64` | No token: `PI_SWITCHBOARD_AUTH_TOKEN` unset and no `authToken` in the volume's `proxy-config.json`, or the variable set but empty |
| Exits at once with status `64`, saying `proxy-config.json` can't be read or parsed | With `PI_SWITCHBOARD_AUTH_TOKEN` unset, the volume's config file is not valid JSON, can't be read, or holds an `authToken` that is not a string: fix the file, or set the variable |
| Exits with status `1`, logging "Refusing to start" | Proxy auth that is set but can't be applied (the image's own check catches the common cases first, above): an empty token, or a `proxy-config.json` that can't be read or parsed while no token is set ([Proxy authentication](configuration.md#proxy-authentication)). Or the admin UI is on but unsafe or unusable ([When it refuses to start](admin-ui.md#when-it-refuses-to-start)), or the shared credential store can't be used ([In Docker](shared-credentials.md#in-docker)) |
| Healthy, but `/v1/models` is empty and `/healthz/models` answers `503` | No login in the volume yet, or none that exposes a model: log in, then check `GET /healthz/creds` |
| `docker compose up` tries to build and fails | The image isn't pulled and there is no `Dockerfile`: set `PI_SWITCHBOARD_VERSION` and `docker compose pull` |
| A browser login ends on a page that doesn't load | Expected: paste that page's URL into pi ([Logging in](#logging-in)) |
