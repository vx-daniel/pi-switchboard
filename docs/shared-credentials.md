# Sharing logins across proxies

Several pi-switchboard instances (on different machines, one of them in AWS, say) can serve the **same** logins, so one proxy can fail without the others losing their models (#401). The logins live in a DynamoDB table instead of each proxy's `auth.json`, and the proxies take turns writing them, so a subscription's refresh token is spent once, however many proxies use it.

It is off unless you set it up. With it off, each proxy keeps its logins in its own `auth.json`, as always.

> **Status.** The store, the DynamoDB table, refreshing and signing in work. Moving a proxy's existing `auth.json` logins into the table (seeding, through the console) is not built yet: until it is, sign each login in again with the store on ([Signing in](#signing-in)).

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

**AWS credentials for each proxy**, from the AWS SDK's usual places: an instance role on EC2, `AWS_PROFILE`, or `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. Never from pi's logins. The identity needs this, and nothing more:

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
      "Action": "kms:DescribeKey",
      "Resource": "arn:aws:kms:REGION:ACCOUNT:key/KEY-ID"
    }
  ]
}
```

`dynamodb:LeadingKeys` keeps a proxy to its own pool. `DescribeTable` and `kms:DescribeKey` let the proxy check, at startup, that the table is encrypted under your key. The key's own policy must let DynamoDB use it for the table, as for any customer-managed key.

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
| `label` | What this proxy is called where its leases are shown. Left out, a random ID per process. Never use a host name or address. |

The section is read when the proxy starts; restart it after a change. A section the proxy can't read (a missing `table`, say) turns the store off, with a warning naming `credentialStore`.

## What changes with it on

- **The proxy's `auth.json` is not read.** Its logins are the table's alone; an environment key (`ANTHROPIC_API_KEY`) or a `models.json` key still works as before.
- **It refuses to start** when its directory is pi's own (`PI_SWITCHBOARD_AGENT_DIR` pointed at `~/.pi/agent`, [Where the files are](configuration.md#where-the-files-are)): a plain `pi` there could spend a refresh token the table holds. It also refuses when the table has other keys, isn't under a customer-managed key, or AWS can't be reached at startup.
- **Refreshing.** pi still decides when a token needs refreshing. The proxy that refreshes first takes the login's lease in the table (a minute), reads the latest version under it, refreshes, and writes the next version; another proxy that wanted to refresh waits, then uses the new token. A proxy that dies holding a lease loses it after a minute.
- **The table unreachable.** A proxy keeps serving the logins it last read until their tokens expire, refreshes none, and fails `GET /healthz/creds` until it reaches the table again.
- **The pi extension** lists the table's logins too, and needs the same AWS credentials in the environment pi starts from.

## Signing in

Sign in once, from any proxy on the pool: `pi-switchboard tui`, then `n`. The login is written to the table, and every proxy on the pool serves it without a restart. Don't use `pi auth login` for these logins: a plain `pi` writes its own `auth.json`, which the proxy doesn't read with the store on.

A headless proxy (in Docker, on a server) needs no terminal of its own: sign in from any other proxy on the pool.

## Checking it

`GET /healthz/creds` shows, with the store on, a `credentialStore` section: whether the table is reachable, this proxy's label or ID, and each login's version and current lease holder. Never a credential. A version goes up by one with each sign-in, refresh and logout.
