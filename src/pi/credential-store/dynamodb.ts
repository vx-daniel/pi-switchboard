/**
 * The shared credential store's DynamoDB backend (#401): one item per login, keyed by the pool
 * (partition key `pool`) and the login (sort key `login`), each write conditional.
 *
 * @remarks
 * An item holds the credential as JSON (`credential`), its `version`, and while a lease is held
 * its `leaseHolder`, `leaseLabel` and `leaseExpires` (epoch milliseconds). Every read is strongly
 * consistent. The table must be encrypted under a customer-managed KMS key, whose policy the
 * operator sets (constitution principle III); {@link checkDynamoDbTable} refuses one that isn't.
 * AWS credentials come from the SDK's usual chain (environment, profile, instance role), never from
 * pi's credential store. Loaded only when the store is on.
 *
 * @packageDocumentation
 */

import {
  type AttributeValue,
  ConditionalCheckFailedException,
  DescribeTableCommand,
  DynamoDBClient,
  GetItemCommand,
  QueryCommand,
  UpdateItemCommand
} from '@aws-sdk/client-dynamodb'
import { DescribeKeyCommand, KMSClient } from '@aws-sdk/client-kms'
import type { Credential } from '@earendil-works/pi-ai'
import type { DynamoDbStoreConfig } from '@proxy/config/credential-store-schema'
import { proxyLogger } from '@proxy/logging'
import {
  type CredentialBackend,
  decodeCredential,
  encodeCredential,
  type Lease,
  type LeaseAttempt,
  type StoredLogin
} from '@proxy/pi/credential-store/backend'

/** Logger for the DynamoDB backend: login names and table problems, never a credential. */
const dynamoLogger = proxyLogger('pi', 'credential-store')

/** How long connecting to AWS may take. */
const CONNECT_TIMEOUT_MS = 3000
/** How long one AWS call may take once connected. */
const REQUEST_TIMEOUT_MS = 5000
/** How many times the SDK tries a call, its own retries included. */
const AWS_ATTEMPTS = 3

/** Attribute names, through placeholders so none collides with a DynamoDB reserved word. */
const NAMES = {
  '#pool': 'pool',
  '#login': 'login',
  '#credential': 'credential',
  '#version': 'version',
  '#holder': 'leaseHolder',
  '#label': 'leaseLabel',
  '#expires': 'leaseExpires'
} as const

/** An item as the SDK returns it. */
type Item = Record<string, AttributeValue>

/**
 * Reads a string attribute.
 *
 * @param item - the item
 * @param name - the attribute
 * @returns its value, or `undefined` when absent or not a string
 */
function stringOf(item: Item, name: string): string | undefined {
  return item[name]?.S
}

/**
 * Reads a number attribute.
 *
 * @param item - the item
 * @param name - the attribute
 * @returns its value, or `undefined` when absent or not a number
 */
function numberOf(item: Item, name: string): number | undefined {
  const text = item[name]?.N
  return text === undefined ? undefined : Number(text)
}

/**
 * Turns an item into a login.
 *
 * @param item - the item
 * @param login - the login's provider ID, as asked for
 * @returns the login
 */
function toLogin(item: Item, login: string): StoredLogin {
  const text = stringOf(item, 'credential')
  const credential = text === undefined ? undefined : decodeCredential(text)
  if (text !== undefined && credential === undefined) {
    dynamoLogger.error(
      'The stored credential for {login} is not one pi can read; it reads as none',
      {
        login
      }
    )
  }
  const holder = stringOf(item, 'leaseHolder')
  const expiresAt = numberOf(item, 'leaseExpires')
  const lease: Lease | undefined =
    holder === undefined || expiresAt === undefined
      ? undefined
      : { holder, label: stringOf(item, 'leaseLabel'), expiresAt }
  return { login, credential, version: numberOf(item, 'version') ?? 0, lease }
}

/** {@link CredentialBackend} over one DynamoDB table and pool; see the module comment. */
export class DynamoDbCredentialBackend implements CredentialBackend {
  readonly #client: DynamoDBClient
  readonly #table: string
  readonly #pool: string

  /**
   * Builds the backend.
   *
   * @param client - the DynamoDB client
   * @param config - the table and pool
   */
  constructor(client: DynamoDBClient, config: Pick<DynamoDbStoreConfig, 'table' | 'pool'>) {
    this.#client = client
    this.#table = config.table
    this.#pool = config.pool
  }

  /**
   * Reads one login, strongly consistent.
   *
   * @param login - the login's provider ID
   * @returns the login, or `undefined` when the table has no item for it
   */
  async get(login: string): Promise<StoredLogin | undefined> {
    const { Item: item } = await this.#client.send(
      new GetItemCommand({ TableName: this.#table, Key: this.#key(login), ConsistentRead: true })
    )
    return item === undefined ? undefined : toLogin(item, login)
  }

  /**
   * Reads every login in the pool, strongly consistent, page by page.
   *
   * @returns the logins
   */
  async list(): Promise<readonly StoredLogin[]> {
    const logins: StoredLogin[] = []
    let start: Item | undefined
    do {
      const page = await this.#client.send(
        new QueryCommand({
          TableName: this.#table,
          KeyConditionExpression: '#pool = :pool',
          ExpressionAttributeNames: { '#pool': NAMES['#pool'] },
          ExpressionAttributeValues: { ':pool': { S: this.#pool } },
          ConsistentRead: true,
          ...(start === undefined ? {} : { ExclusiveStartKey: start })
        })
      )
      for (const record of page.Items ?? []) {
        const login = stringOf(record, 'login')
        if (login !== undefined) logins.push(toLogin(record, login))
      }
      start = page.LastEvaluatedKey
    } while (start !== undefined)
    return logins
  }

  /**
   * Takes a login's lease: a conditional update that holds when no one holds it, it lapsed by
   * `now`, or the caller holds it.
   *
   * @param login - the login's provider ID
   * @param lease - the lease to take
   * @param now - the caller's time
   * @returns the login under the lease, or the lease that stopped it
   */
  async acquireLease(login: string, lease: Lease, now: number): Promise<LeaseAttempt> {
    const label = lease.label === undefined ? ' REMOVE #label' : ', #label = :label'
    try {
      const { Attributes: item } = await this.#client.send(
        new UpdateItemCommand({
          TableName: this.#table,
          Key: this.#key(login),
          UpdateExpression: `SET #holder = :holder, #expires = :expires${label}`,
          ConditionExpression:
            'attribute_not_exists(#holder) OR #expires <= :now OR #holder = :holder',
          ExpressionAttributeNames: {
            '#holder': NAMES['#holder'],
            '#expires': NAMES['#expires'],
            '#label': NAMES['#label']
          },
          ExpressionAttributeValues: {
            ':holder': { S: lease.holder },
            ':expires': { N: String(lease.expiresAt) },
            ':now': { N: String(now) },
            ...(lease.label === undefined ? {} : { ':label': { S: lease.label } })
          },
          ReturnValues: 'ALL_NEW',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD'
        })
      )
      return { acquired: true, login: toLogin(item ?? {}, login) }
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error
      const held = toLogin(error.Item ?? {}, login).lease
      // The condition failed, so a lease is held; an item without one would have passed.
      return {
        acquired: false,
        lease: held ?? { holder: 'unknown', label: undefined, expiresAt: now }
      }
    }
  }

  /**
   * Writes a login's credential as the next version, conditional on the version read.
   *
   * @param login - the login's provider ID
   * @param credential - the credential, or `undefined` for a logout
   * @param expectedVersion - the version the writer read
   * @param signal - abandons the call when it fires
   * @returns `false` when the stored version had moved on
   */
  async write(
    login: string,
    credential: Credential | undefined,
    expectedVersion: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    const set =
      credential === undefined
        ? 'SET #version = :next REMOVE #credential'
        : 'SET #version = :next, #credential = :credential'
    try {
      await this.#client.send(
        new UpdateItemCommand({
          TableName: this.#table,
          Key: this.#key(login),
          UpdateExpression: set,
          ConditionExpression:
            expectedVersion === 0 ? 'attribute_not_exists(#version)' : '#version = :expected',
          ExpressionAttributeNames: {
            '#version': NAMES['#version'],
            '#credential': NAMES['#credential']
          },
          ExpressionAttributeValues: {
            ':next': { N: String(expectedVersion + 1) },
            ...(expectedVersion === 0 ? {} : { ':expected': { N: String(expectedVersion) } }),
            ...(credential === undefined
              ? {}
              : { ':credential': { S: encodeCredential(credential) } })
          }
        }),
        signal === undefined ? {} : { abortSignal: signal }
      )
      return true
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false
      throw error
    }
  }

  /**
   * Clears a login's lease if `holder` still holds it; one someone else took is left alone.
   *
   * @param login - the login's provider ID
   * @param holder - the holder's ID
   */
  async releaseLease(login: string, holder: string): Promise<void> {
    try {
      await this.#client.send(
        new UpdateItemCommand({
          TableName: this.#table,
          Key: this.#key(login),
          UpdateExpression: 'REMOVE #holder, #expires, #label',
          ConditionExpression: '#holder = :holder',
          ExpressionAttributeNames: {
            '#holder': NAMES['#holder'],
            '#expires': NAMES['#expires'],
            '#label': NAMES['#label']
          },
          ExpressionAttributeValues: { ':holder': { S: holder } }
        })
      )
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error
    }
  }

  /**
   * A login's key in the table.
   *
   * @param login - the login's provider ID
   * @returns the key
   */
  #key(login: string): Item {
    return { pool: { S: this.#pool }, login: { S: login } }
  }
}

/**
 * Says why a table can't hold the shared store: the wrong keys, or not encrypted under a
 * customer-managed KMS key (constitution principle III).
 *
 * @param dynamo - the DynamoDB client
 * @param kms - the KMS client
 * @param table - the table's name
 * @returns the problem, or `undefined` when the table will do
 */
export async function checkDynamoDbTable(
  dynamo: DynamoDBClient,
  kms: KMSClient,
  table: string
): Promise<string | undefined> {
  const { Table: description } = await dynamo.send(new DescribeTableCommand({ TableName: table }))
  const keys = description?.KeySchema ?? []
  const hash = keys.find((key) => key.KeyType === 'HASH')?.AttributeName
  const range = keys.find((key) => key.KeyType === 'RANGE')?.AttributeName
  if (hash !== 'pool' || range !== 'login') {
    return `table ${table} must have partition key "pool" and sort key "login" (both strings)`
  }
  const encryption = description?.SSEDescription
  const keyArn = encryption?.KMSMasterKeyArn
  if (encryption?.Status !== 'ENABLED' || encryption.SSEType !== 'KMS' || keyArn === undefined) {
    return `table ${table} must be encrypted under a customer-managed KMS key`
  }
  const { KeyMetadata: key } = await kms.send(new DescribeKeyCommand({ KeyId: keyArn }))
  if (key?.KeyManager !== 'CUSTOMER') {
    return `table ${table} is encrypted under an AWS-managed key; it must use a customer-managed KMS key`
  }
  return undefined
}

/**
 * Opens the DynamoDB backend after checking its table.
 *
 * @param config - the store's settings
 * @returns the backend
 * @throws Error naming the problem when the table won't do, or what AWS answered
 */
export async function openDynamoDbBackend(config: DynamoDbStoreConfig): Promise<CredentialBackend> {
  // The SDK's HTTP handler waits forever by default: a lost network would hang every read pi makes
  // instead of failing over to the last version read.
  const options = {
    ...(config.region === undefined ? {} : { region: config.region }),
    maxAttempts: AWS_ATTEMPTS,
    requestHandler: { connectionTimeout: CONNECT_TIMEOUT_MS, requestTimeout: REQUEST_TIMEOUT_MS }
  }
  const dynamo = new DynamoDBClient(options)
  const problem = await checkDynamoDbTable(dynamo, new KMSClient(options), config.table)
  if (problem !== undefined) throw new Error(problem)
  return new DynamoDbCredentialBackend(dynamo, config)
}
