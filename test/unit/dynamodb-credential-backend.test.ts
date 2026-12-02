/**
 * The DynamoDB backend of the shared credential store (#401), against scripted AWS answers (no
 * network): how it reads items back, what a failed condition means for each call, paging, and why
 * a table is refused at startup. The conditions themselves were checked against DynamoDB Local;
 * the in-memory backend reproduces them for the store's own tests.
 */

import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  type AttributeValue
} from '@aws-sdk/client-dynamodb'
import { KMSClient } from '@aws-sdk/client-kms'
import { decodeCredential } from '@proxy/pi/credential-store/backend'
import { checkDynamoDbTable, DynamoDbCredentialBackend } from '@proxy/pi/credential-store/dynamodb'
import { describe, expect, test } from 'vite-plus/test'

/** Answers one AWS call by its command's name and input, or throws as AWS would. */
type Responder = (command: string, input: unknown) => Record<string, unknown>

/** Test-only AWS credentials, so the SDK never looks for real ones. */
const TEST_CREDENTIALS = { accessKeyId: 'test', secretAccessKey: 'notarealsecret-test' }

/**
 * Adds a middleware that answers every call from `respond`, before any request is signed or sent.
 *
 * @param client - the client
 * @param respond - the answers
 * @param calls - collects each call's command and input
 */
function script(
  client: DynamoDBClient | KMSClient,
  respond: Responder,
  calls: { command: string; input: unknown }[]
): void {
  const answer = async (
    command: string,
    input: unknown
  ): Promise<{ output: { $metadata: object }; response: object }> => {
    await Promise.resolve()
    calls.push({ command, input })
    return { output: { $metadata: {}, ...respond(command, input) }, response: {} }
  }
  const step = { step: 'initialize', name: 'scripted' } as const
  // Two branches: each client's stack types its middleware by its own commands.
  if (client instanceof DynamoDBClient) {
    client.middlewareStack.add(
      (_next, context) => async (args) => answer(context.commandName ?? '', args.input),
      step
    )
  } else {
    client.middlewareStack.add(
      (_next, context) => async (args) => answer(context.commandName ?? '', args.input),
      step
    )
  }
}

/**
 * Makes a DynamoDB client whose calls `respond` answers.
 *
 * @param respond - the answers
 * @returns the client, and the calls it received
 */
function dynamo(respond: Responder): {
  client: DynamoDBClient
  calls: { command: string; input: unknown }[]
} {
  const client = new DynamoDBClient({ region: 'us-west-2', credentials: TEST_CREDENTIALS })
  const calls: { command: string; input: unknown }[] = []
  script(client, respond, calls)
  return { client, calls }
}

/**
 * Makes a KMS client whose calls `respond` answers.
 *
 * @param respond - the answers
 * @returns the client
 */
function kms(respond: Responder): KMSClient {
  const client = new KMSClient({ region: 'us-west-2', credentials: TEST_CREDENTIALS })
  script(client, respond, [])
  return client
}

/**
 * A failed condition, as DynamoDB reports one, with the item as it was.
 *
 * @param item - the item, as `ReturnValuesOnConditionCheckFailure: ALL_OLD` returns it
 * @returns the error
 */
function conditionFailed(item?: Record<string, AttributeValue>): ConditionalCheckFailedException {
  return new ConditionalCheckFailedException({
    message: 'The conditional request failed',
    $metadata: {},
    ...(item === undefined ? {} : { Item: item })
  })
}

/** A stored OAuth credential's JSON, with a provider-specific field pi keeps. */
const OAUTH_JSON = JSON.stringify({
  type: 'oauth',
  refresh: 'r1',
  access: 'a1',
  expires: 5,
  accountId: 'acct'
})

describe('DynamoDbCredentialBackend', () => {
  // Catches a lease read back without its label or expiry, or a credential that loses the
  // provider-specific fields pi needs to refresh it.
  test('reads an item back as the login, its credential, version and lease', async () => {
    const { client } = dynamo(() => ({
      Item: {
        pool: { S: 'j5' },
        login: { S: 'anthropic' },
        credential: { S: OAUTH_JSON },
        version: { N: '7' },
        leaseHolder: { S: 'id-1' },
        leaseLabel: { S: 'office' },
        leaseExpires: { N: '1000' }
      }
    }))

    expect(
      await new DynamoDbCredentialBackend(client, { table: 't', pool: 'j5' }).get('anthropic')
    ).toEqual({
      login: 'anthropic',
      credential: JSON.parse(OAUTH_JSON),
      version: 7,
      lease: { holder: 'id-1', label: 'office', expiresAt: 1000 }
    })
  })

  // Catches a pool with more logins than one page answers losing the rest.
  test('lists every page of the pool', async () => {
    const { client, calls } = dynamo((_command, input) =>
      typeof input === 'object' && input !== null && 'ExclusiveStartKey' in input
        ? { Items: [{ login: { S: 'groq' }, version: { N: '1' } }] }
        : {
            Items: [{ login: { S: 'anthropic' }, version: { N: '2' } }],
            LastEvaluatedKey: { pool: { S: 'j5' }, login: { S: 'anthropic' } }
          }
    )

    const logins = await new DynamoDbCredentialBackend(client, { table: 't', pool: 'j5' }).list()

    expect({ logins: logins.map(({ login }) => login), calls: calls.length }).toEqual({
      logins: ['anthropic', 'groq'],
      calls: 2
    })
  })

  // Catches a held lease read as taken (two holders refreshing at once), or the holder that
  // stopped it lost, so a waiting instance can't say who holds the login.
  test("taking a held lease reports its holder instead, from the item's old values", async () => {
    const { client } = dynamo(() => {
      throw conditionFailed({
        leaseHolder: { S: 'id-2' },
        leaseExpires: { N: '9000' }
      })
    })
    const backend = new DynamoDbCredentialBackend(client, { table: 't', pool: 'j5' })

    expect(
      await backend.acquireLease('anthropic', { holder: 'me', label: undefined, expiresAt: 5 }, 1)
    ).toEqual({ acquired: false, lease: { holder: 'id-2', label: undefined, expiresAt: 9000 } })
  })

  // Catches a stale write reported as written (the store would cache a credential the table
  // refused), or a release that throws when someone else took the lease meanwhile.
  test('a failed condition makes a write false and a release a no-op; other errors propagate', async () => {
    let failure: Error = conditionFailed()
    const { client } = dynamo(() => {
      throw failure
    })
    const backend = new DynamoDbCredentialBackend(client, { table: 't', pool: 'j5' })

    const written = await backend.write('anthropic', { type: 'api_key', key: 'k' }, 3)
    await backend.releaseLease('anthropic', 'me')
    failure = new Error('AccessDeniedException')

    expect(written).toBe(false)
    await expect(backend.write('anthropic', undefined, 3)).rejects.toThrow('AccessDeniedException')
  })
})

describe('checkDynamoDbTable', () => {
  const table =
    (description: Record<string, unknown>): Responder =>
    () => ({ Table: description })
  const KEYS = {
    KeySchema: [
      { AttributeName: 'pool', KeyType: 'HASH' },
      { AttributeName: 'login', KeyType: 'RANGE' }
    ]
  }
  const ENCRYPTED = {
    SSEDescription: { Status: 'ENABLED', SSEType: 'KMS', KMSMasterKeyArn: 'arn:aws:kms:k' }
  }

  // Catches a proxy starting on a table whose items it can't address, or one whose logins sit
  // under a key the operator doesn't control (constitution principle III).
  test.each([
    [
      'other keys',
      { KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }] },
      'CUSTOMER',
      'table t must have partition key "pool" and sort key "login" (both strings)'
    ],
    [
      'the AWS-owned key',
      KEYS,
      'CUSTOMER',
      'table t must be encrypted under a customer-managed KMS key'
    ],
    [
      'an AWS-managed key',
      { ...KEYS, ...ENCRYPTED },
      'AWS',
      'table t is encrypted under an AWS-managed key; it must use a customer-managed KMS key'
    ],
    ['a customer-managed key', { ...KEYS, ...ENCRYPTED }, 'CUSTOMER', undefined]
  ])('with %s, says %s', async (_case, description, keyManager, problem) => {
    const { client } = dynamo(table(description))

    expect(
      await checkDynamoDbTable(
        client,
        kms(() => ({ KeyMetadata: { KeyManager: keyManager } })),
        't'
      )
    ).toBe(problem)
  })
})

describe('decodeCredential', () => {
  // Catches a corrupt item read as a login, or an API key carrying fields pi doesn't store.
  test.each([
    ['not JSON', '{', undefined],
    ['no type', '{"key":"k"}', undefined],
    ['an API key', '{"type":"api_key","key":"k","extra":1}', { type: 'api_key', key: 'k' }],
    ['an OAuth login', OAUTH_JSON, JSON.parse(OAUTH_JSON)]
  ])('%s', (_case, text, credential) => {
    expect(decodeCredential(text)).toEqual(credential)
  })
})
