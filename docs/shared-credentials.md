# Sharing logins across proxies

Several pi-switchboard instances (on different machines, one of them in AWS, say) can serve the **same** logins, so one proxy can fail without the others losing their models (#401). The logins live in a DynamoDB table instead of each proxy's `auth.json`, and the proxies take turns writing them, so a subscription's refresh token is spent once, however many proxies use it.

It is off unless you set it up. With it off, each proxy keeps its logins in its own `auth.json`, as always.

## Why not copy `auth.json`

A subscription login (Claude, ChatGPT) keeps a refresh token that works once: whoever refreshes first gets a new one, and every other copy of the old one is dead. Two proxies with a copy of the same `auth.json` refresh independently, and one of them loses the login. The shared store lets exactly one proxy refresh at a time, writes the new token where every proxy reads it, and refuses a write from a proxy that read an older version.

## What you need

**A DynamoDB table** with:

| | |
|---|---|
| Partition key | `pool` (String) |
| Sort key | `login` (String) |
| Encryption | A **customer-managed** KMS key, whose key policy you set. The proxy refuses to start with the AWS-owned or AWS-managed key. |
| Capacity | On-demand is enough: a few reads per request at most, a write per refresh. |

One table can hold several pools; a proxy reads and writes only its own pool's items.

**AWS credentials for each proxy**, from the AWS SDK's usual places: an instance role on EC2, `AWS_PROFILE`, or `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Never from pi's logins. The identity needs at least this:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:GetItem",
        "dynamodb:Query",
        "dynamodb:UpdateItem",
        "dynamodb:DescribeTable"
      ],
      "Resource": "arn:aws:dynamodb:REGION:ACCOUNT:table/TABLE",
      "Condition": {
        "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": ["POOL"] }
      }
    },
    {
      "Effect": "Allow",
      "Action": ["kms:DescribeKey", "kms:Decrypt"],
      "Resource": "arn:aws:kms:REGION:ACCOUNT:key/KEY-ID",
      "Condition": {
        "StringEquals": { "kms:ViaService": "dynamodb.REGION.amazonaws.com" }
      }
    }
  ]
}
```

`dynamodb:LeadingKeys` keeps a proxy to its own pool. `DescribeTable` and `kms:DescribeKey` let the proxy check, at startup, that the table is encrypted under your key. With a customer-managed key, DynamoDB decrypts the table's key on behalf of each caller, so the proxy's identity also needs `kms:Decrypt` through DynamoDB (`kms:ViaService`), granted here or in the key's own policy, which must also let DynamoDB use the key, as for any customer-managed key.

> **Not yet checked against real AWS.** This policy follows AWS's documentation; it is checked against a real table and key in #401's live check. Until then, an `AccessDeniedException` at startup or on a request points here.

## Turning it on

In each proxy's `proxy-config.json`:

```json
{
  "credentialStore": {
    "backend": "dynamodb",
    "table": "pi-switchboard-logins",
    "region": "us-west-2",
    "pool": "j5",
    "label": "office"
  }
}
```

| Field | What it is |
|---|---|
| `backend` | `dynamodb`, the one backend so far |
| `table` | The table's name or ARN |
| `region` | The table's region; left out, the AWS SDK's (`AWS_REGION`, the profile) |
| `pool` | Which logins this proxy shares; `default` when left out |
| `label` | What this proxy is called where its leases are shown, up to 40 characters. Left out, a random ID per process. Never use a host name or address. |

The section is read when the proxy starts; restart it after a change. A section the proxy can't read (a missing `table`, say) turns the store off, with a warning naming `credentialStore`.

## What changes with it on

- **The proxy's `auth.json` is not read.** Its logins are the table's alone; an environment key (`ANTHROPIC_API_KEY`) or a `models.json` key still works as before.
- **It refuses to start** when its directory is pi's own (`PI_SWITCHBOARD_AGENT_DIR` pointed at `~/.pi/agent`, [Where the files are](configuration.md#where-the-files-are)): a plain `pi` there could spend a refresh token the table holds. It also refuses when the table has other keys, isn't under a customer-managed key, or AWS can't be reached at startup.
- **Refreshing.** pi still decides when a token needs refreshing. The proxy that refreshes first takes the login's lease in the table (a minute), reads the latest version under it, refreshes, and writes the next version; another proxy that wanted to refresh waits, then uses the new token. A proxy that dies holding a lease loses it after a minute. A write that fails is retried; one that still fails is kept in memory and served, and written once the table is back, since the old token is already spent.
- **Every request reads the table.** pi reads a login's credential for each request, and each read asks the table for the latest version: a few milliseconds from the same region, more from far away. Calls to AWS time out after a few seconds, and once one fails the proxy leaves the table alone for 5 seconds, serving what it last read, before trying it again, so an outage doesn't slow every request by the timeouts.
- **The table unreachable.** A proxy keeps serving the logins it last read, refreshes none, and fails `GET /healthz/creds` until it reaches the table again. pi refreshes a token in its last 5 minutes, so a login stops being served then, not at expiry: its requests answer `503` `credential_store_unreachable`, or move on to an alias's next target when its `fallbackOn` names `unavailable`, and nothing is recorded against the login (no failure, no cooldown). A credential refreshed just before the outage, which the table never took, keeps its lease, so no other proxy refreshes with the spent token; it is written once the table is back. The health check names the failure by its code (`ETIMEDOUT`, `AccessDeniedException`); the message is in the log.
- **The pi extension** lists the table's logins too, and needs the same AWS credentials in the environment pi starts from.

## In Docker

The image sets both `PI_SWITCHBOARD_AGENT_DIR` and pi's `PI_CODING_AGENT_DIR` to its volume, so the proxy there runs from pi's own directory, and with the store on it refuses to start. Give pi another directory, which the proxy then never uses:

```yaml
services:
  proxy:
    environment:
      PI_CODING_AGENT_DIR: /tmp/pi-unused
```

Sign logins in with the proxy's own console in the container, on another port than the running proxy's: `docker compose exec -it proxy node dist/index.mjs tui --port 4143`, then `n` (4143: the admin UI, when it is on, holds 4142). Not with the image's `pi` login command, which writes pi's own `auth.json`. Or sign in from any other proxy on the pool. AWS credentials come from the host's instance role, or the usual `AWS_*` variables in `environment`.

## Signing in

Sign in once, from any proxy on the pool: `pi-switchboard tui`, then `n`. The login is written to the table, and every proxy on the pool serves it without a restart: each lists the table every 30 seconds. Don't use `pi auth login` for these logins: a plain `pi` writes its own `auth.json`, which the proxy doesn't read with the store on.

A headless proxy (in Docker, on a server) needs no terminal of its own: sign in from any other proxy on the pool.

## Moving your logins in

A proxy that turns the store on serves the store's logins only: the ones in its own `auth.json` wait, unserved. At startup it says which ones the table doesn't have yet ("move them in") and which ones it has under the same name ("remove them from auth.json"). Both are handled from that proxy's console: `pi-switchboard tui`, then `m`.

- **It asks first.** It lists the logins it will move, and the ones it will leave, then waits for **Move them**. It never moves anything at startup or on its own.
- **A moved login leaves `auth.json`.** Once the table has it, its copy in `auth.json` is removed, so only one copy of the refresh token remains. It doesn't come back if you turn the store off later: the proxy is then signed out of it until you sign in again.
- **A name the table already holds is not moved.** Names such as `anthropic-2` are local, so it may be a different account. If it is, sign it in again under another name first.
- **A name logged out across the pool is not moved back in.** The logout may have been deliberate (a credential you suspect is compromised). Sign in again instead.
- **Then it offers to remove the leftovers from `auth.json`.** Logins left in both places (a held name, a pool logout, or a copy whose removal failed) can only be removed from `auth.json` here, as `x` and `n` reach the table and not the file. It lists them apart: copies that are the same credential as the table's; copies that aren't (another account, or an older copy), which deserve a second look; and names logged out across the pool. It shows no credential. It waits for **Remove them from auth.json**; the table's records stay. A copy whose name the table no longer knows is kept, as it may be the only one.
- **Nothing is lost when the table can't be written.** The login stays in `auth.json`, the table gets nothing, and `m` can be pressed again.

Move each proxy's logins from its own console. A login moved from one proxy is served by every proxy on the pool.

## Checking it

`GET /healthz/creds` shows, with the store on, a `credentialStore` section: whether the table is reachable, this proxy's label or ID, and each login's version and current lease holder. Never a credential. A version goes up by one with each sign-in, refresh and logout.
