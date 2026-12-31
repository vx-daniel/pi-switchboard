# Pi Integration

Install as a pi package to get the `/proxy` command family. It needs the GitHub Packages setup in [Installation](install.md#installation) first:

```bash
pi install npm:@vx-daniel/pi-switchboard
```

The extension runs inside pi, but the proxy it starts serves the proxy's own logins and models, from its own directory (`~/.pi-switchboard`, [Where the files are](configuration.md#where-the-files-are)), not pi's: your `/login` logins stay pi's, so after upgrading the extension's model list is empty until you sign the proxy in. Sign it in once with `PI_CODING_AGENT_DIR=~/.pi-switchboard pi auth login <provider>` or `pi-switchboard tui` (`n`). `/proxy verify`, `/proxy models`, `/proxy zed-sync` and the model picker list the proxy's models, and `scoped` exposure reads the `enabledModels` in the proxy's directory. To serve pi's own logins as before, set `PI_SWITCHBOARD_AGENT_DIR=~/.pi/agent` in the environment pi starts from.

## Command family

```
/proxy               Open the settings panel
/proxy start         Start the proxy server
/proxy stop          Stop the proxy started by /proxy (session or detached); one started elsewhere is left running
/proxy restart       Stop, then start the proxy
/proxy status        Show proxy status
/proxy verify        Check the exposure config against the proxy's models
/proxy models        List the exposed models
/proxy zed-sync      Sync exposed models to Zed's settings.json (--dry-run to preview)
/proxy config        Open the settings panel
/proxy show          Summarize current configuration (the auth token as a short preview)
/proxy token         Show the whole proxy auth token, to copy into a client
/proxy path          Show config file location
/proxy reset         Restore default settings
/proxy help          Show usage
```

`/proxy token` prints the whole secret into the pi session, where it stays in the scrollback; `/proxy show` and the settings panel only ever show a short preview.

## Settings panel

`/proxy` (or `/proxy config`) opens an interactive settings panel where you can configure proxy auth, the [host/origin guard](configuration.md#running-without-a-token), lifetime (detached or session), bind address, port, remote images, the docs page, the experimental [Responses API](api.md#responses-api-experimental), stats, body size limit, upstream timeout, log level, default reasoning effort, unsupported fields, model ID format, exposure mode, the `custom` model selection, and Zed sync. Changes are saved to `proxy-config.json` in the proxy's directory (`~/.pi-switchboard` by default; `/proxy path` shows it) immediately. The model ID format, exposure mode and model selection apply from the next request; the proxy's other settings apply when it next starts (`/proxy restart`). The panel has no row for provider prefixes, aliases, routing or login labels: set those in the file, in the console (`pi-switchboard tui`, with the npm CLI installed), or in [the admin UI](admin-ui.md), which a proxy started by `/proxy` also serves once `adminUi.enabled` is set in the file. Budgets, the console log file, the admin UI's own settings, the shared credential store and the usage export have no row either ([Every setting](configuration.md#every-setting)). A `proxy-config.json` that can't be read or isn't valid JSON is never saved over: the panel doesn't open and says why, until the file is fixed or removed, or `/proxy reset` replaces it with the defaults. With proxy auth off, `/proxy show` says who can use the proxy without a token.

## Zed sync

`/proxy zed-sync` writes the exposed models into Zed's global `settings.json`, under the provider name `zed.providerName` (`Pi Proxy` by default); `--dry-run` shows the change without writing it. With `zed.autoSync` on, the extension syncs when a pi session starts and after the settings panel saves a change. It uses the first of these files that exists, and skips the sync with a warning when none does:

1. `$CUSTOM_DATA_DIR/settings.json`, a location of your choosing (Zed itself does not read this variable);
2. `$XDG_CONFIG_HOME/zed/settings.json`;
3. `$HOME/.config/zed/settings.json`, where Zed keeps it on macOS, and on Linux without `XDG_CONFIG_HOME`.
