import type { AuthorizationServerBinding } from "@cloudflare/workers-oauth-provider";
import type { ActionRecord, ActionStatus } from "../../src/domain/models/action-record.model";
import type { AuthenticatedUserProps, AuthWorkerEnvironment, McpWorkerEnvironment } from "../../src/domain/models/environment.model";
import type { AuthServerEntrypoint } from "../../src/workers/auth-server";
import type mcpServerDefaultExport from "../../src/workers/mcp-server";
import { installCloudflareWorkersRuntimeShim } from "./cloudflare-workers-shim";

/**
 * @description Default OAuth 2.1 Authorization Server issuer URL used across local E2E verification tests.
 */
export const DEFAULT_OAUTH_ISSUER_URL = "http://localhost:8788";

/**
 * @description Default canonical MCP Resource URL used across local E2E verification tests.
 */
export const DEFAULT_MCP_RESOURCE_URL = "http://localhost:8787/mcp";

/**
 * @description Default Azure DevOps organization identifier configured in test environments.
 */
export const DEFAULT_AZURE_DEVOPS_ORGANIZATION = "example-org";

/**
 * @description Default Azure DevOps Personal Access Token configured in test environments.
 */
export const DEFAULT_AZURE_DEVOPS_TOKEN = "test-personal-access-token";

/**
 * @description Default Client ID Metadata Document URL representing a modern OAuth 2.1 client.
 */
export const DEFAULT_CLIENT_METADATA_URL = "https://app.example.com/oauth/client.json";

/**
 * @description Default loopback redirect URI advertised by the test Client ID Metadata Document.
 */
export const DEFAULT_CLIENT_REDIRECT_URL = "http://127.0.0.1:41999/callback";

/**
 * @description Internal representation of a stored entry inside `MockKeyValueNamespace`.
 */
interface StoredKeyValueEntry {
  /**
   * @description Serialized raw string or binary-encoded value stored in KV.
   */
  value: string;

  /**
   * @description Optional expiration timestamp in Unix epoch seconds.
   */
  expirationEpochSeconds?: number;

  /**
   * @description Optional arbitrary metadata associated with the KV entry.
   */
  metadata: unknown;
}

/**
 * @description Stateful in-memory implementation of Cloudflare `KVNamespace` supporting `get` (text/json/arrayBuffer/stream),
 * `getWithMetadata`, `put` (with `expiration`/`expirationTtl`/`metadata`), `delete`, and `list` pagination.
 */
export class MockKeyValueNamespace implements KVNamespace {
  /**
   * @description Underlying key-value storage map keyed by KV entry name.
   */
  private readonly entries: Map<string, StoredKeyValueEntry> = new Map<string, StoredKeyValueEntry>();

  /**
   * @description Checks whether a stored entry has expired and evicts it when past its expiration timestamp.
   * @param key Key name to inspect.
   * @returns Active `StoredKeyValueEntry` or `undefined` if missing or expired.
   */
  private getActiveEntry(key: string): StoredKeyValueEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    const currentEpochSeconds = Math.floor(Date.now() / 1000);
    if (entry.expirationEpochSeconds !== undefined && currentEpochSeconds >= entry.expirationEpochSeconds) {
      this.entries.delete(key);
      return undefined;
    }

    return entry;
  }

  /**
   * @description Converts a stored string entry into the requested KV output type.
   * @param rawValue Stored string value.
   * @param outputType Requested output representation (`text`, `json`, `arrayBuffer`, or `stream`).
   * @returns Converted value matching the requested representation.
   */
  private convertStoredValue(rawValue: string, outputType: "text" | "json" | "arrayBuffer" | "stream"): unknown {
    if (outputType === "json") {
      return JSON.parse(rawValue) as unknown;
    }

    if (outputType === "arrayBuffer") {
      return new TextEncoder().encode(rawValue).buffer;
    }

    if (outputType === "stream") {
      const encodedBytes = new TextEncoder().encode(rawValue);
      return new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(encodedBytes);
          controller.close();
        },
      });
    }

    return rawValue;
  }

  /**
   * @description Extracts the requested output representation from KV `get` / `getWithMetadata` arguments.
   * @param optionsOrType Second argument passed to `get` or `getWithMetadata`.
   * @returns Normalized output representation string.
   */
  private resolveOutputType(
    optionsOrType?: string | Partial<KVNamespaceGetOptions<undefined>> | KVNamespaceGetOptions<"text" | "json" | "arrayBuffer" | "stream">,
  ): "text" | "json" | "arrayBuffer" | "stream" {
    if (typeof optionsOrType === "string") {
      if (optionsOrType === "json" || optionsOrType === "arrayBuffer" || optionsOrType === "stream") {
        return optionsOrType;
      }
      return "text";
    }

    if (optionsOrType && typeof optionsOrType === "object" && "type" in optionsOrType && optionsOrType.type) {
      return optionsOrType.type;
    }

    return "text";
  }

  /**
   * @description Retrieves a KV entry as text.
   * @param key Entry key or list of keys.
   * @param options Optional KV read configuration.
   * @returns Promise resolving to the stored text or `null` when absent.
   */
  public get(key: string, options?: Partial<KVNamespaceGetOptions<undefined>>): Promise<string | null>;

  /**
   * @description Retrieves a KV entry as text.
   * @param key Entry key.
   * @param type Literal `"text"` output selector.
   * @returns Promise resolving to the stored text or `null` when absent.
   */
  public get(key: string, type: "text"): Promise<string | null>;

  /**
   * @description Retrieves a KV entry parsed as JSON.
   * @template ExpectedValue Parsed JSON value type.
   * @param key Entry key.
   * @param type Literal `"json"` output selector.
   * @returns Promise resolving to the parsed JSON value or `null` when absent.
   */
  public get<ExpectedValue = unknown>(key: string, type: "json"): Promise<ExpectedValue | null>;

  /**
   * @description Retrieves a KV entry as an `ArrayBuffer`.
   * @param key Entry key.
   * @param type Literal `"arrayBuffer"` output selector.
   * @returns Promise resolving to an `ArrayBuffer` or `null` when absent.
   */
  public get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;

  /**
   * @description Retrieves a KV entry as a `ReadableStream`.
   * @param key Entry key.
   * @param type Literal `"stream"` output selector.
   * @returns Promise resolving to a `ReadableStream` or `null` when absent.
   */
  public get(key: string, type: "stream"): Promise<ReadableStream | null>;

  /**
   * @description Retrieves a KV entry using explicit text options.
   * @param key Entry key.
   * @param options Options selecting `"text"` output.
   * @returns Promise resolving to stored text or `null`.
   */
  public get(key: string, options?: KVNamespaceGetOptions<"text">): Promise<string | null>;

  /**
   * @description Retrieves a KV entry parsed as JSON using options.
   * @template ExpectedValue Parsed JSON value type.
   * @param key Entry key.
   * @param options Options selecting `"json"` output.
   * @returns Promise resolving to parsed JSON value or `null`.
   */
  public get<ExpectedValue = unknown>(key: string, options?: KVNamespaceGetOptions<"json">): Promise<ExpectedValue | null>;

  /**
   * @description Retrieves a KV entry as an `ArrayBuffer` using options.
   * @param key Entry key.
   * @param options Options selecting `"arrayBuffer"` output.
   * @returns Promise resolving to an `ArrayBuffer` or `null`.
   */
  public get(key: string, options?: KVNamespaceGetOptions<"arrayBuffer">): Promise<ArrayBuffer | null>;

  /**
   * @description Retrieves a KV entry as a `ReadableStream` using options.
   * @param key Entry key.
   * @param options Options selecting `"stream"` output.
   * @returns Promise resolving to a `ReadableStream` or `null`.
   */
  public get(key: string, options?: KVNamespaceGetOptions<"stream">): Promise<ReadableStream | null>;

  /**
   * @description Batch-retrieves multiple KV entries as text.
   * @param key Array of entry keys.
   * @param type Literal `"text"` output selector.
   * @returns Promise resolving to a key-to-value map.
   */
  public get(key: Array<string>, type: "text"): Promise<Map<string, string | null>>;

  /**
   * @description Batch-retrieves multiple KV entries parsed as JSON.
   * @template ExpectedValue Parsed JSON value type.
   * @param key Array of entry keys.
   * @param type Literal `"json"` output selector.
   * @returns Promise resolving to a key-to-parsed-value map.
   */
  public get<ExpectedValue = unknown>(key: Array<string>, type: "json"): Promise<Map<string, ExpectedValue | null>>;

  /**
   * @description Batch-retrieves multiple KV entries as text with options.
   * @param key Array of entry keys.
   * @param options Optional text output options.
   * @returns Promise resolving to a key-to-value map.
   */
  public get(key: Array<string>, options?: Partial<KVNamespaceGetOptions<undefined>>): Promise<Map<string, string | null>>;

  /**
   * @description Batch-retrieves multiple KV entries as text with explicit options.
   * @param key Array of entry keys.
   * @param options Options selecting `"text"` output.
   * @returns Promise resolving to a key-to-value map.
   */
  public get(key: Array<string>, options?: KVNamespaceGetOptions<"text">): Promise<Map<string, string | null>>;

  /**
   * @description Batch-retrieves multiple KV entries parsed as JSON with explicit options.
   * @template ExpectedValue Parsed JSON value type.
   * @param key Array of entry keys.
   * @param options Options selecting `"json"` output.
   * @returns Promise resolving to a key-to-parsed-value map.
   */
  public get<ExpectedValue = unknown>(key: Array<string>, options?: KVNamespaceGetOptions<"json">): Promise<Map<string, ExpectedValue | null>>;

  /**
   * @description Implements all Cloudflare `KVNamespace.get` overloads against the in-memory store.
   * @param key Single key or array of keys to read.
   * @param optionsOrType Output format selector or options object.
   * @returns Promise resolving to the requested value, `null`, or batch `Map`.
   */
  public async get(
    key: string | Array<string>,
    optionsOrType?: string | Partial<KVNamespaceGetOptions<undefined>> | KVNamespaceGetOptions<"text" | "json" | "arrayBuffer" | "stream">,
  ): Promise<string | unknown | ArrayBuffer | ReadableStream | Map<string, unknown> | null> {
    const outputType = this.resolveOutputType(optionsOrType);

    if (Array.isArray(key)) {
      const resultMap = new Map<string, unknown>();
      for (const itemKey of key) {
        const entry = this.getActiveEntry(itemKey);
        resultMap.set(itemKey, entry ? this.convertStoredValue(entry.value, outputType) : null);
      }
      return resultMap;
    }

    const entry = this.getActiveEntry(key);
    if (!entry) {
      return null;
    }

    return this.convertStoredValue(entry.value, outputType);
  }

  /**
   * @description Lists keys matching an optional prefix with cursor-based pagination.
   * @template Metadata Metadata type stored alongside listed keys.
   * @param options Listing options (`prefix`, `limit`, `cursor`).
   * @returns Promise resolving to a Cloudflare `KVNamespaceListResult`.
   */
  public async list<Metadata = unknown>(options?: KVNamespaceListOptions): Promise<KVNamespaceListResult<Metadata, string>> {
    const prefix = options?.prefix ?? "";
    const limit = options?.limit ?? 1000;
    const startOffset = options?.cursor ? Number(options.cursor) : 0;

    const matchingKeys: KVNamespaceListKey<Metadata, string>[] = [];
    for (const keyName of [...this.entries.keys()].sort()) {
      const activeEntry = this.getActiveEntry(keyName);
      if (!activeEntry) {
        continue;
      }
      if (prefix && !keyName.startsWith(prefix)) {
        continue;
      }
      matchingKeys.push({
        name: keyName,
        expiration: activeEntry.expirationEpochSeconds,
        metadata: activeEntry.metadata as Metadata,
      });
    }

    const pageSlice = matchingKeys.slice(startOffset, startOffset + limit);
    const nextOffset = startOffset + pageSlice.length;
    if (nextOffset < matchingKeys.length) {
      return {
        list_complete: false,
        keys: pageSlice,
        cursor: String(nextOffset),
        cacheStatus: null,
      };
    }

    return {
      list_complete: true,
      keys: pageSlice,
      cacheStatus: null,
    };
  }

  /**
   * @description Stores a string or binary value in the in-memory KV store with optional expiration and metadata.
   * @param key Entry key name.
   * @param value Value to store.
   * @param options Optional expiration and metadata configuration.
   * @returns Promise resolving once the value has been stored.
   */
  public async put(key: string, value: string | ArrayBuffer | ArrayBufferView | ReadableStream, options?: KVNamespacePutOptions): Promise<void> {
    let serializedValue: string;
    if (typeof value === "string") {
      serializedValue = value;
    } else if (value instanceof ArrayBuffer) {
      serializedValue = new TextDecoder().decode(value);
    } else if (ArrayBuffer.isView(value)) {
      serializedValue = new TextDecoder().decode(value);
    } else {
      serializedValue = await new Response(value).text();
    }

    let expirationEpochSeconds: number | undefined;
    if (options?.expiration !== undefined) {
      expirationEpochSeconds = options.expiration;
    } else if (options?.expirationTtl !== undefined) {
      expirationEpochSeconds = Math.floor(Date.now() / 1000) + options.expirationTtl;
    }

    this.entries.set(key, {
      value: serializedValue,
      expirationEpochSeconds,
      metadata: options?.metadata ?? null,
    });
  }

  /**
   * @description Retrieves a KV entry together with its metadata as text.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param options Optional read configuration.
   * @returns Promise resolving to value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, options?: Partial<KVNamespaceGetOptions<undefined>>): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata as text.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param type Literal `"text"` output selector.
   * @returns Promise resolving to value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, type: "text"): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata parsed as JSON.
   * @template ExpectedValue Parsed JSON value type.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param type Literal `"json"` output selector.
   * @returns Promise resolving to parsed JSON value and metadata.
   */
  public getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(key: string, type: "json"): Promise<KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata as an `ArrayBuffer`.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param type Literal `"arrayBuffer"` output selector.
   * @returns Promise resolving to `ArrayBuffer` value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, type: "arrayBuffer"): Promise<KVNamespaceGetWithMetadataResult<ArrayBuffer, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata as a `ReadableStream`.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param type Literal `"stream"` output selector.
   * @returns Promise resolving to `ReadableStream` value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, type: "stream"): Promise<KVNamespaceGetWithMetadataResult<ReadableStream, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata as text using options.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param options Options selecting `"text"` output.
   * @returns Promise resolving to text value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, options: KVNamespaceGetOptions<"text">): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata parsed as JSON using options.
   * @template ExpectedValue Parsed JSON value type.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param options Options selecting `"json"` output.
   * @returns Promise resolving to parsed JSON value and metadata.
   */
  public getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(key: string, options: KVNamespaceGetOptions<"json">): Promise<KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata as an `ArrayBuffer` using options.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param options Options selecting `"arrayBuffer"` output.
   * @returns Promise resolving to `ArrayBuffer` value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, options: KVNamespaceGetOptions<"arrayBuffer">): Promise<KVNamespaceGetWithMetadataResult<ArrayBuffer, Metadata>>;

  /**
   * @description Retrieves a KV entry together with its metadata as a `ReadableStream` using options.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Entry key.
   * @param options Options selecting `"stream"` output.
   * @returns Promise resolving to `ReadableStream` value and metadata.
   */
  public getWithMetadata<Metadata = unknown>(key: string, options: KVNamespaceGetOptions<"stream">): Promise<KVNamespaceGetWithMetadataResult<ReadableStream, Metadata>>;

  /**
   * @description Batch-retrieves KV entries together with metadata as text.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Array of entry keys.
   * @param type Literal `"text"` output selector.
   * @returns Promise resolving to a key-to-result map.
   */
  public getWithMetadata<Metadata = unknown>(key: Array<string>, type: "text"): Promise<Map<string, KVNamespaceGetWithMetadataResult<string, Metadata>>>;

  /**
   * @description Batch-retrieves KV entries together with metadata parsed as JSON.
   * @template ExpectedValue Parsed JSON value type.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Array of entry keys.
   * @param type Literal `"json"` output selector.
   * @returns Promise resolving to a key-to-result map.
   */
  public getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(key: Array<string>, type: "json"): Promise<Map<string, KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>>;

  /**
   * @description Batch-retrieves KV entries together with metadata as text using options.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Array of entry keys.
   * @param options Optional read configuration.
   * @returns Promise resolving to a key-to-result map.
   */
  public getWithMetadata<Metadata = unknown>(key: Array<string>, options?: Partial<KVNamespaceGetOptions<undefined>>): Promise<Map<string, KVNamespaceGetWithMetadataResult<string, Metadata>>>;

  /**
   * @description Batch-retrieves KV entries together with metadata as text using explicit options.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Array of entry keys.
   * @param options Options selecting `"text"` output.
   * @returns Promise resolving to a key-to-result map.
   */
  public getWithMetadata<Metadata = unknown>(key: Array<string>, options?: KVNamespaceGetOptions<"text">): Promise<Map<string, KVNamespaceGetWithMetadataResult<string, Metadata>>>;

  /**
   * @description Batch-retrieves KV entries together with metadata parsed as JSON using explicit options.
   * @template ExpectedValue Parsed JSON value type.
   * @template Metadata Metadata type stored alongside the value.
   * @param key Array of entry keys.
   * @param options Options selecting `"json"` output.
   * @returns Promise resolving to a key-to-result map.
   */
  public getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: Array<string>,
    options?: KVNamespaceGetOptions<"json">,
  ): Promise<Map<string, KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>>;

  /**
   * @description Implements `KVNamespace.getWithMetadata` for single and batch keys against the in-memory store.
   * @template ExpectedValue Output value type.
   * @template Metadata Metadata type.
   * @param key Single key or array of entry keys.
   * @param optionsOrType Output format selector or options object.
   * @returns Promise resolving to value, metadata, and `cacheStatus`, or batch `Map`.
   */
  public async getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: string | Array<string>,
    optionsOrType?: string | Partial<KVNamespaceGetOptions<undefined>> | KVNamespaceGetOptions<"text" | "json" | "arrayBuffer" | "stream">,
  ): Promise<KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata> | Map<string, KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>> {
    const outputType = this.resolveOutputType(optionsOrType);

    if (Array.isArray(key)) {
      const resultMap = new Map<string, KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>();
      for (const itemKey of key) {
        const itemEntry = this.getActiveEntry(itemKey);
        resultMap.set(
          itemKey,
          itemEntry
            ? {
                value: this.convertStoredValue(itemEntry.value, outputType) as ExpectedValue,
                metadata: (itemEntry.metadata ?? null) as Metadata | null,
                cacheStatus: null,
              }
            : {
                value: null,
                metadata: null,
                cacheStatus: null,
              },
        );
      }
      return resultMap;
    }

    const entry = this.getActiveEntry(key);
    if (!entry) {
      return {
        value: null,
        metadata: null,
        cacheStatus: null,
      };
    }

    return {
      value: this.convertStoredValue(entry.value, outputType) as ExpectedValue,
      metadata: (entry.metadata ?? null) as Metadata | null,
      cacheStatus: null,
    };
  }

  /**
   * @description Deletes an entry by key from the in-memory KV store.
   * @param key Entry key name to remove.
   * @returns Promise resolving once the entry has been removed.
   */
  public async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }
}

/**
 * @description Configuration options for `MockD1Database` supporting legacy schema simulation.
 */
export interface MockD1DatabaseOptions {
  /**
   * @description When true, initializes the simulated `actions` table without the `owner_user_id` column
   * so tests can verify `ALTER TABLE actions ADD COLUMN owner_user_id ...` migration and recovery behavior.
   */
  simulateLegacyMissingOwnerColumn?: boolean;
}

/**
 * @description Creates a deterministic `D1Meta` metadata payload for mock query responses.
 * @param changes Number of rows modified by the statement.
 * @param rowsRead Number of rows inspected by the statement.
 * @returns Populated `D1Meta` object.
 */
function createD1Metadata(changes: number, rowsRead: number): D1Meta & Record<string, unknown> {
  return {
    duration: 1,
    size_after: 4096,
    rows_read: rowsRead,
    rows_written: changes,
    last_row_id: 1,
    changed_db: changes > 0,
    changes,
  };
}

/**
 * @description Stateful prepared statement implementation backing `MockD1Database`.
 */
class MockD1PreparedStatement implements D1PreparedStatement {
  /**
   * @description SQL query text associated with this prepared statement.
   */
  private readonly querySql: string;

  /**
   * @description Parent `MockD1Database` instance executing statements.
   */
  private readonly database: MockD1Database;

  /**
   * @description Bound positional parameters supplied via `.bind(...)`.
   */
  private readonly boundValues: unknown[];

  /**
   * @description Initializes a new MockD1PreparedStatement.
   * @param database Parent `MockD1Database`.
   * @param querySql SQL statement text.
   * @param boundValues Positional parameter values.
   */
  public constructor(database: MockD1Database, querySql: string, boundValues: unknown[] = []) {
    this.database = database;
    this.querySql = querySql;
    this.boundValues = boundValues;
  }

  /**
   * @description Returns a new prepared statement bound with the provided positional arguments.
   * @param values Positional parameter values.
   * @returns Bound `D1PreparedStatement` instance.
   */
  public bind(...values: unknown[]): D1PreparedStatement {
    return new MockD1PreparedStatement(this.database, this.querySql, values);
  }

  /**
   * @description Executes the statement and returns the first row (or specific column) or `null`.
   * @template RowType Expected row type.
   * @param columnName Optional column name to extract.
   * @returns Promise resolving to the first matched row, extracted column value, or `null`.
   */
  public first<RowType = unknown>(columnName: string): Promise<RowType | null>;

  /**
   * @description Executes the statement and returns the first row or `null`.
   * @template RowType Expected row type.
   * @returns Promise resolving to the first matched row or `null`.
   */
  public first<RowType = Record<string, unknown>>(): Promise<RowType | null>;

  /**
   * @description Executes a `SELECT` query and returns the first matching record or column value.
   * @template RowType Expected row or scalar type.
   * @param columnName Optional single-column selector.
   * @returns Promise resolving to the matching row, column value, or `null`.
   */
  public async first<RowType = Record<string, unknown>>(columnName?: string): Promise<RowType | null> {
    const queryResult = await this.database.executeStatement<Record<string, unknown>>(this.querySql, this.boundValues);
    const firstRow = queryResult.results[0];
    if (!firstRow) {
      return null;
    }

    if (columnName !== undefined) {
      return (firstRow[columnName] ?? null) as RowType | null;
    }

    return firstRow as RowType;
  }

  /**
   * @description Executes a write or DDL statement and returns a Cloudflare `D1Result`.
   * @template RowType Expected row type.
   * @returns Promise resolving to the `D1Result`.
   */
  public async run<RowType = Record<string, unknown>>(): Promise<D1Result<RowType>> {
    return this.database.executeStatement<RowType>(this.querySql, this.boundValues);
  }

  /**
   * @description Executes a query and returns all matching rows in a `D1Result`.
   * @template RowType Expected row type.
   * @returns Promise resolving to the `D1Result` containing all matched rows.
   */
  public async all<RowType = Record<string, unknown>>(): Promise<D1Result<RowType>> {
    return this.database.executeStatement<RowType>(this.querySql, this.boundValues);
  }

  /**
   * @description Executes a query and returns raw row arrays, optionally prefixed with column names.
   * @template RowTuple Expected array tuple type.
   * @param options Raw format options specifying whether to include column headers.
   * @returns Promise resolving to raw row arrays.
   */
  public raw<RowTuple = unknown[]>(options: { columnNames: true }): Promise<[string[], ...RowTuple[]]>;

  /**
   * @description Executes a query and returns raw row arrays without column headers.
   * @template RowTuple Expected array tuple type.
   * @param options Optional raw format options.
   * @returns Promise resolving to raw row arrays.
   */
  public raw<RowTuple = unknown[]>(options?: { columnNames?: false }): Promise<RowTuple[]>;

  /**
   * @description Executes a query and returns raw row value arrays.
   * @template RowTuple Expected array tuple type.
   * @param options Raw output configuration.
   * @returns Promise resolving to raw row arrays.
   */
  public async raw<RowTuple = unknown[]>(options?: { columnNames?: boolean }): Promise<RowTuple[] | [string[], ...RowTuple[]]> {
    const queryResult = await this.database.executeStatement<Record<string, unknown>>(this.querySql, this.boundValues);
    const rowsAsValues = queryResult.results.map((row) => Object.values(row)) as RowTuple[];
    if (options?.columnNames && queryResult.results.length > 0) {
      const headers = Object.keys(queryResult.results[0]);
      return [headers, ...rowsAsValues];
    }
    return rowsAsValues;
  }
}

/**
 * @description Internal simulated row stored in the mock D1 `skills` table.
 */
interface MockD1SkillRow {
  slug: string;
  name: string;
  description: string;
  frontmatter_json: string;
  prompt_name: string | null;
  prompt_title: string | null;
  prompt_description: string | null;
  prompt_arguments_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

/**
 * @description Internal simulated row stored in the mock D1 `skill_files` table.
 */
interface MockD1SkillFileRow {
  skill_slug: string;
  relative_path: string;
  content: string;
  mime_type: string;
  size_bytes: number;
  sha256_digest: string;
  updated_at: number;
}

/**
 * @description Stateful in-memory Cloudflare `D1Database` mock supporting `actions`, `skills`, and `skill_files` tables,
 * `ALTER TABLE actions ADD COLUMN owner_user_id ...` migration simulation, `duplicate column` errors,
 * `INSERT OR REPLACE`, `SELECT`, `DELETE`, and `UPDATE` statements.
 * Always instantiate a fresh `MockD1Database` per test so repository `WeakSet` caches remain isolated.
 */
export class MockD1Database implements D1Database {
  /**
   * @description Stored rows in the simulated `actions` table keyed by `id`.
   */
  private readonly actionRows: Map<string, ActionRecord> = new Map<string, ActionRecord>();

  /**
   * @description Stored rows in the simulated `skills` table keyed by `slug`.
   */
  private readonly skillRows: Map<string, MockD1SkillRow> = new Map<string, MockD1SkillRow>();

  /**
   * @description Stored rows in the simulated `skill_files` table keyed by `${skill_slug}::${relative_path}`.
   */
  private readonly skillFileRows: Map<string, MockD1SkillFileRow> = new Map<string, MockD1SkillFileRow>();

  /**
   * @description Log of every SQL statement passed to `.prepare(...)` and executed.
   */
  public readonly executedSqlStatements: string[] = [];

  /**
   * @description Tracks whether the simulated `actions` table currently contains the `owner_user_id` column.
   */
  private hasOwnerUserIdColumn: boolean;

  /**
   * @description Initializes a new MockD1Database instance.
   * @param options Optional legacy schema simulation flags.
   */
  public constructor(options: MockD1DatabaseOptions = {}) {
    this.hasOwnerUserIdColumn = !options.simulateLegacyMissingOwnerColumn;
  }

  /**
   * @description Seeds an `ActionRecord` directly into the simulated `actions` table for test setup.
   * @param actionRecord Action record to store directly without going through repository DDL.
   */
  public seedActionRecord(actionRecord: ActionRecord): void {
    this.actionRows.set(actionRecord.id, { ...actionRecord });
  }

  /**
   * @description Retrieves a copy of a stored `ActionRecord` directly for test assertions.
   * @param actionId Action identifier (`act_<16-hex>`).
   * @returns Stored `ActionRecord` copy or `undefined` if not present.
   */
  public getStoredActionRecord(actionId: string): ActionRecord | undefined {
    const record = this.actionRows.get(actionId);
    return record ? { ...record } : undefined;
  }

  /**
   * @description Allows tests to toggle whether `owner_user_id` exists on the simulated table
   * after initialization to exercise `D1ActionRepository` missing-column recovery paths.
   * @param isPresent True when the column should exist; false to simulate a missing column.
   */
  public setOwnerUserIdColumnPresent(isPresent: boolean): void {
    this.hasOwnerUserIdColumn = isPresent;
  }

  /**
   * @description Returns whether the simulated `actions` table currently exposes `owner_user_id`.
   * @returns True when `owner_user_id` is present on the simulated table.
   */
  public isOwnerUserIdColumnPresent(): boolean {
    return this.hasOwnerUserIdColumn;
  }

  /**
   * @description Prepares a SQL statement for execution against the mock D1 database.
   * @param query SQL statement string.
   * @returns Prepared `D1PreparedStatement` instance.
   */
  public prepare(query: string): D1PreparedStatement {
    return new MockD1PreparedStatement(this, query);
  }

  /**
   * @description Executes an array of prepared statements sequentially.
   * @template RowType Expected row type.
   * @param statements Array of prepared statements.
   * @returns Promise resolving to an array of `D1Result` values.
   */
  public async batch<RowType = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<RowType>[]> {
    const results: D1Result<RowType>[] = [];
    for (const statement of statements) {
      results.push(await statement.run<RowType>());
    }
    return results;
  }

  /**
   * @description Executes raw SQL strings separated by semicolons.
   * @param query Raw SQL text.
   * @returns Promise resolving to a `D1ExecResult`.
   */
  public async exec(query: string): Promise<D1ExecResult> {
    const segments = query
      .split(";")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);

    for (const segment of segments) {
      await this.executeStatement(segment, []);
    }

    return {
      count: segments.length,
      duration: 1,
    };
  }

  /**
   * @description Creates a mock D1 session anchored to this database instance.
   * @returns `D1DatabaseSession` delegating back to this database.
   */
  public withSession(): D1DatabaseSession {
    return {
      prepare: (query: string): D1PreparedStatement => this.prepare(query),
      batch: <RowType = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<RowType>[]> => this.batch<RowType>(statements),
      getBookmark(): D1SessionBookmark | null {
        return "mock-bookmark-1";
      },
    };
  }

  /**
   * @description Returns an empty `ArrayBuffer` stub for the deprecated D1 `dump()` method.
   * @returns Promise resolving to an empty `ArrayBuffer`.
   */
  public async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }

  /**
   * @description Executes a single SQL statement against the in-memory `actions` store.
   * @template RowType Expected result row type.
   * @param rawSql SQL statement string.
   * @param boundValues Positional parameters bound to placeholders.
   * @returns Promise resolving to a Cloudflare `D1Result`.
   * @throws Error on simulated SQLite schema errors (`duplicate column name: owner_user_id`, `no such column: owner_user_id`, or unsupported SQL).
   */
  public async executeStatement<RowType = Record<string, unknown>>(rawSql: string, boundValues: unknown[]): Promise<D1Result<RowType>> {
    const normalizedSql = rawSql.replace(/\s+/g, " ").trim();
    this.executedSqlStatements.push(normalizedSql);

    if (
      /^CREATE TABLE IF NOT EXISTS actions\b/i.test(normalizedSql) ||
      /^CREATE TABLE IF NOT EXISTS skills\b/i.test(normalizedSql) ||
      /^CREATE TABLE IF NOT EXISTS skill_files\b/i.test(normalizedSql)
    ) {
      return {
        success: true,
        meta: createD1Metadata(0, 0),
        results: [],
      };
    }

    if (/^ALTER TABLE actions ADD COLUMN owner_user_id\b/i.test(normalizedSql)) {
      if (this.hasOwnerUserIdColumn) {
        throw new Error("D1_ERROR: duplicate column name: owner_user_id");
      }
      this.hasOwnerUserIdColumn = true;
      for (const [actionId, existingRecord] of this.actionRows.entries()) {
        if (!existingRecord.owner_user_id) {
          this.actionRows.set(actionId, {
            ...existingRecord,
            owner_user_id: "authorized-operator",
          });
        }
      }
      return {
        success: true,
        meta: createD1Metadata(0, 0),
        results: [],
      };
    }

    if (/^CREATE INDEX IF NOT EXISTS\b/i.test(normalizedSql)) {
      if (normalizedSql.includes("owner_user_id") && !this.hasOwnerUserIdColumn) {
        throw new Error("D1_ERROR: no such column: owner_user_id");
      }
      return {
        success: true,
        meta: createD1Metadata(0, 0),
        results: [],
      };
    }

    if (/^INSERT OR REPLACE INTO actions\b/i.test(normalizedSql)) {
      if (!this.hasOwnerUserIdColumn) {
        throw new Error("D1_ERROR: table actions has no column named owner_user_id (no such column: owner_user_id)");
      }

      const [id, ownerUserId, toolName, actionType, targetId, previewSummary, requestParameters, status, azureDevOpsResponse, telegramMessageId, createdAt, expiresAt] = boundValues;

      const record: ActionRecord = {
        id: String(id),
        owner_user_id: String(ownerUserId),
        tool_name: String(toolName),
        action_type: String(actionType),
        target_id: targetId === null || targetId === undefined ? null : String(targetId),
        preview_summary: String(previewSummary),
        request_params: String(requestParameters),
        status: String(status) as ActionStatus,
        ado_response: azureDevOpsResponse === null || azureDevOpsResponse === undefined ? null : String(azureDevOpsResponse),
        telegram_message_id: telegramMessageId === null || telegramMessageId === undefined ? null : Number(telegramMessageId),
        created_at: Number(createdAt),
        expires_at: Number(expiresAt),
      };

      this.actionRows.set(record.id, record);
      return {
        success: true,
        meta: createD1Metadata(1, 0),
        results: [],
      };
    }

    if (/^SELECT\b.*\bFROM actions WHERE id = \?(?:\s+AND owner_user_id = \?)?$/i.test(normalizedSql)) {
      if (!this.hasOwnerUserIdColumn) {
        throw new Error("D1_ERROR: no such column: owner_user_id");
      }

      const actionId = String(boundValues[0] ?? "");
      const hasOwnerFilter = /AND owner_user_id = \?/i.test(normalizedSql);
      const ownerFilterValue = hasOwnerFilter ? String(boundValues[1] ?? "") : undefined;
      const existingRecord = this.actionRows.get(actionId);

      if (!existingRecord) {
        return {
          success: true,
          meta: createD1Metadata(0, 0),
          results: [],
        };
      }

      if (hasOwnerFilter && existingRecord.owner_user_id !== ownerFilterValue) {
        return {
          success: true,
          meta: createD1Metadata(0, 1),
          results: [],
        };
      }

      return {
        success: true,
        meta: createD1Metadata(0, 1),
        results: [{ ...existingRecord } as unknown as RowType],
      };
    }

    if (/^UPDATE actions SET\b/i.test(normalizedSql)) {
      const atomicClaimMatch = normalizedSql.match(/^UPDATE actions SET status = \? WHERE id = \? AND status = 'Hold' AND expires_at >= \?$/i);
      if (atomicClaimMatch) {
        const targetStatus = String(boundValues[0] ?? "") as ActionStatus;
        const actionId = String(boundValues[1] ?? "");
        const currentTimestampMilliseconds = Number(boundValues[2] ?? 0);
        const existingRecord = this.actionRows.get(actionId);

        if (!existingRecord || existingRecord.status !== "Hold" || existingRecord.expires_at < currentTimestampMilliseconds) {
          return {
            success: true,
            meta: createD1Metadata(0, existingRecord ? 1 : 0),
            results: [],
          };
        }

        this.actionRows.set(actionId, {
          ...existingRecord,
          status: targetStatus,
        });
        return {
          success: true,
          meta: createD1Metadata(1, 1),
          results: [],
        };
      }

      const conditionalExpireMatch = normalizedSql.match(/^UPDATE actions SET status = 'Expired' WHERE id = \? AND status = 'Hold'$/i);
      if (conditionalExpireMatch) {
        const actionId = String(boundValues[0] ?? "");
        const existingRecord = this.actionRows.get(actionId);

        if (!existingRecord || existingRecord.status !== "Hold") {
          return {
            success: true,
            meta: createD1Metadata(0, existingRecord ? 1 : 0),
            results: [],
          };
        }

        this.actionRows.set(actionId, {
          ...existingRecord,
          status: "Expired",
        });
        return {
          success: true,
          meta: createD1Metadata(1, 1),
          results: [],
        };
      }

      const actionId = String(boundValues[boundValues.length - 1] ?? "");
      const existingRecord = this.actionRows.get(actionId);
      if (!existingRecord) {
        return {
          success: true,
          meta: createD1Metadata(0, 0),
          results: [],
        };
      }

      const setClauseMatch = normalizedSql.match(/^UPDATE actions SET (.+) WHERE id = \?$/i);
      const assignments = setClauseMatch ? setClauseMatch[1].split(",").map((part) => part.trim()) : [];
      const updatedRecord: ActionRecord = { ...existingRecord };

      assignments.forEach((assignment, index) => {
        const columnValue = boundValues[index];
        if (assignment.startsWith("status")) {
          updatedRecord.status = String(columnValue) as ActionStatus;
        } else if (assignment.startsWith("ado_response")) {
          updatedRecord.ado_response = columnValue === null || columnValue === undefined ? null : String(columnValue);
        } else if (assignment.startsWith("telegram_message_id")) {
          updatedRecord.telegram_message_id = columnValue === null || columnValue === undefined ? null : Number(columnValue);
        }
      });

      this.actionRows.set(actionId, updatedRecord);
      return {
        success: true,
        meta: createD1Metadata(1, 1),
        results: [],
      };
    }

    if (/^INSERT OR REPLACE INTO skills\b/i.test(normalizedSql)) {
      const [slug, name, description, frontmatterJson, promptName, promptTitle, promptDescription, promptArgumentsJson, enabled, createdAt, updatedAt] = boundValues;
      const row: MockD1SkillRow = {
        slug: String(slug),
        name: String(name),
        description: String(description),
        frontmatter_json: String(frontmatterJson),
        prompt_name: promptName === null || promptName === undefined ? null : String(promptName),
        prompt_title: promptTitle === null || promptTitle === undefined ? null : String(promptTitle),
        prompt_description: promptDescription === null || promptDescription === undefined ? null : String(promptDescription),
        prompt_arguments_json: String(promptArgumentsJson),
        enabled: Number(enabled),
        created_at: Number(createdAt),
        updated_at: Number(updatedAt),
      };
      this.skillRows.set(row.slug, row);
      return {
        success: true,
        meta: createD1Metadata(1, 0),
        results: [],
      };
    }

    if (/^INSERT OR REPLACE INTO skill_files\b/i.test(normalizedSql)) {
      const [skillSlug, relativePath, content, mimeType, sizeBytes, sha256Digest, updatedAt] = boundValues;
      const row: MockD1SkillFileRow = {
        skill_slug: String(skillSlug),
        relative_path: String(relativePath),
        content: String(content),
        mime_type: String(mimeType),
        size_bytes: Number(sizeBytes),
        sha256_digest: String(sha256Digest),
        updated_at: Number(updatedAt),
      };
      this.skillFileRows.set(`${row.skill_slug}::${row.relative_path}`, row);
      return {
        success: true,
        meta: createD1Metadata(1, 0),
        results: [],
      };
    }

    if (/^DELETE FROM skill_files WHERE skill_slug = \?$/i.test(normalizedSql)) {
      const targetSlug = String(boundValues[0] ?? "");
      let deletedCount = 0;
      for (const [compositeKey, fileRow] of this.skillFileRows.entries()) {
        if (fileRow.skill_slug === targetSlug) {
          this.skillFileRows.delete(compositeKey);
          deletedCount++;
        }
      }
      return {
        success: true,
        meta: createD1Metadata(deletedCount, deletedCount),
        results: [],
      };
    }

    if (/^DELETE FROM skills WHERE slug = \?$/i.test(normalizedSql)) {
      const targetSlug = String(boundValues[0] ?? "");
      const existed = this.skillRows.delete(targetSlug);
      return {
        success: true,
        meta: createD1Metadata(existed ? 1 : 0, existed ? 1 : 0),
        results: [],
      };
    }

    if (/^UPDATE skills SET enabled = \?, updated_at = \? WHERE slug = \?$/i.test(normalizedSql)) {
      const enabledValue = Number(boundValues[0] ?? 0);
      const updatedAt = Number(boundValues[1] ?? Date.now());
      const targetSlug = String(boundValues[2] ?? "");
      const existingRow = this.skillRows.get(targetSlug);
      if (!existingRow) {
        return {
          success: true,
          meta: createD1Metadata(0, 0),
          results: [],
        };
      }
      this.skillRows.set(targetSlug, {
        ...existingRow,
        enabled: enabledValue,
        updated_at: updatedAt,
      });
      return {
        success: true,
        meta: createD1Metadata(1, 1),
        results: [],
      };
    }

    if (/^SELECT\b.*\bFROM skills\b/i.test(normalizedSql)) {
      if (/WHERE slug = \?/i.test(normalizedSql)) {
        const targetSlug = String(boundValues[0] ?? "");
        const row = this.skillRows.get(targetSlug);
        const enabledRequired = /AND enabled = 1/i.test(normalizedSql);
        if (!row || (enabledRequired && row.enabled !== 1)) {
          return {
            success: true,
            meta: createD1Metadata(0, row ? 1 : 0),
            results: [],
          };
        }
        return {
          success: true,
          meta: createD1Metadata(0, 1),
          results: [{ ...row } as unknown as RowType],
        };
      }

      const enabledOnly = /WHERE enabled = 1/i.test(normalizedSql);
      const rows = [...this.skillRows.values()]
        .filter((row) => !enabledOnly || row.enabled === 1)
        .sort((left, right) => (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0))
        .map((row) => ({ ...row }) as unknown as RowType);
      return {
        success: true,
        meta: createD1Metadata(0, rows.length),
        results: rows,
      };
    }

    if (/^SELECT\b.*\bFROM skill_files\b/i.test(normalizedSql)) {
      const includesContent = /\bcontent\b/i.test(normalizedSql.split(/\bFROM\b/i)[0] ?? "");

      if (/INNER JOIN skills ON/i.test(normalizedSql)) {
        const targetSlug = String(boundValues[0] ?? "");
        const targetPath = String(boundValues[1] ?? "");
        const parentSkill = this.skillRows.get(targetSlug);
        const fileRow = this.skillFileRows.get(`${targetSlug}::${targetPath}`);
        if (!parentSkill || parentSkill.enabled !== 1 || !fileRow) {
          return {
            success: true,
            meta: createD1Metadata(0, 0),
            results: [],
          };
        }
        return {
          success: true,
          meta: createD1Metadata(0, 1),
          results: [{ ...fileRow } as unknown as RowType],
        };
      }

      if (/WHERE skill_slug = \? AND relative_path = \?$/i.test(normalizedSql)) {
        const targetSlug = String(boundValues[0] ?? "");
        const targetPath = String(boundValues[1] ?? "");
        const fileRow = this.skillFileRows.get(`${targetSlug}::${targetPath}`);
        return {
          success: true,
          meta: createD1Metadata(0, fileRow ? 1 : 0),
          results: fileRow ? [{ ...fileRow } as unknown as RowType] : [],
        };
      }

      const targetSlug = /WHERE skill_slug = \?/i.test(normalizedSql) ? String(boundValues[0] ?? "") : undefined;
      const rows = [...this.skillFileRows.values()]
        .filter((row) => targetSlug === undefined || row.skill_slug === targetSlug)
        .sort((left, right) => {
          if (left.skill_slug !== right.skill_slug) {
            return left.skill_slug < right.skill_slug ? -1 : 1;
          }
          return left.relative_path < right.relative_path ? -1 : left.relative_path > right.relative_path ? 1 : 0;
        })
        .map((row) => {
          if (includesContent) {
            return { ...row } as unknown as RowType;
          }
          const { content: _omittedContent, ...metadataOnly } = row;
          return metadataOnly as unknown as RowType;
        });

      return {
        success: true,
        meta: createD1Metadata(0, rows.length),
        results: rows,
      };
    }

    throw new Error(`MockD1Database unsupported SQL statement: ${normalizedSql}`);
  }
}

/**
 * @description Execution context test wrapper exposing pending `waitUntil` promises for deterministic async assertions.
 */
export interface MockExecutionContextHandle {
  /**
   * @description Cloudflare `ExecutionContext` object passed to Worker entrypoints and handlers.
   */
  executionContext: ExecutionContext;

  /**
   * @description Awaits all background promises registered via `waitUntil(...)`.
   * @returns Promise resolving when all scheduled background tasks complete.
   */
  flushWaitUntil(): Promise<void>;
}

/**
 * @description Creates a Cloudflare `ExecutionContext` mock capturing `waitUntil` background tasks.
 * @returns Execution context handle with `flushWaitUntil()`.
 */
export function createMockExecutionContext(): MockExecutionContextHandle {
  const pendingPromises: Promise<unknown>[] = [];

  const executionContext = {
    waitUntil(promise: Promise<unknown>): void {
      pendingPromises.push(promise);
    },
    passThroughOnException(): void {
      // No-op in unit/integration test harness.
    },
    abort(): void {
      // No-op in unit/integration test harness.
    },
    props: {},
  } as unknown as ExecutionContext;

  return {
    executionContext,
    async flushWaitUntil(): Promise<void> {
      await Promise.allSettled(pendingPromises);
    },
  };
}

/**
 * @description Recorded outbound HTTP request captured by `installControlledFetchMock`.
 */
export interface RecordedOutboundFetchRequest {
  /**
   * @description Request URL string.
   */
  requestUrl: string;

  /**
   * @description HTTP method name.
   */
  method: string;

  /**
   * @description Flattened lowercase HTTP headers map.
   */
  headers: Record<string, string>;

  /**
   * @description Optional decoded UTF-8 request body string.
   */
  bodyText: string | null;
}

/**
 * @description Route handler callback used by `installControlledFetchMock` to answer external HTTP calls deterministically.
 * @param requestUrl Outbound target URL string.
 * @param requestOptions Outbound RequestInit options if provided.
 * @returns Mock HTTP Response or `undefined` to fall through to default/error handling.
 */
export type OutboundFetchRouteHandler = (requestUrl: string, requestOptions?: RequestInit) => Response | Promise<Response> | undefined;

/**
 * @description Handle returned by `installControlledFetchMock` for inspecting captured calls and restoring `globalThis.fetch`.
 */
export interface ControlledFetchController {
  /**
   * @description All outbound HTTP requests intercepted while the fetch mock is active.
   */
  recordedRequests: RecordedOutboundFetchRequest[];

  /**
   * @description Restores `globalThis.fetch` back to its previous implementation.
   */
  restore(): void;
}

/**
 * @description Installs a controlled `globalThis.fetch` interceptor for CIMD metadata documents, Azure DevOps REST API,
 * and Telegram Bot API calls, failing fast on unexpected external network requests.
 * @param routeHandler Optional custom handler inspected before built-in CIMD/Telegram/Azure DevOps defaults.
 * @returns Controller exposing `recordedRequests` and `restore()`.
 */
export function installControlledFetchMock(routeHandler?: OutboundFetchRouteHandler): ControlledFetchController {
  const originalFetch = globalThis.fetch;
  const recordedRequests: RecordedOutboundFetchRequest[] = [];
  let nextTelegramMessageId = 9001;

  const mockedFetch: typeof fetch = async (input: RequestInfo | URL, requestOptions?: RequestInit): Promise<Response> => {
    const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (requestOptions?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const headerEntries = new Headers(requestOptions?.headers ?? (input instanceof Request ? input.headers : undefined));
    const headers: Record<string, string> = {};
    headerEntries.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    let bodyText: string | null = null;
    if (requestOptions?.body !== undefined && requestOptions.body !== null) {
      if (typeof requestOptions.body === "string") {
        bodyText = requestOptions.body;
      } else if (requestOptions.body instanceof Uint8Array || requestOptions.body instanceof ArrayBuffer) {
        bodyText = new TextDecoder().decode(requestOptions.body);
      } else {
        bodyText = await new Response(requestOptions.body).text();
      }
    } else if (input instanceof Request && input.body !== null) {
      bodyText = await input.clone().text();
    }

    recordedRequests.push({
      requestUrl,
      method,
      headers,
      bodyText,
    });

    if (routeHandler) {
      const customResponse = await routeHandler(requestUrl, requestOptions);
      if (customResponse) {
        return customResponse;
      }
    }

    if (requestUrl === DEFAULT_CLIENT_METADATA_URL) {
      return new Response(
        JSON.stringify({
          client_id: DEFAULT_CLIENT_METADATA_URL,
          client_name: "Test MCP Client",
          redirect_uris: [DEFAULT_CLIENT_REDIRECT_URL],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    if (requestUrl.startsWith("https://api.telegram.org/")) {
      const allocatedMessageId = nextTelegramMessageId++;
      return new Response(
        JSON.stringify({
          ok: true,
          result: {
            message_id: allocatedMessageId,
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    if (requestUrl.startsWith("https://dev.azure.com/")) {
      if (requestUrl.includes("/_apis/projects")) {
        return new Response(
          JSON.stringify({
            value: [
              { id: "proj-1", name: "ExampleProject", state: "wellFormed" },
              { id: "proj-2", name: "Platform", state: "wellFormed" },
            ],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      if (requestUrl.includes("/items")) {
        return new Response("export const hello = 'world';\n", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        });
      }

      if (requestUrl.includes("/_apis/wit/workitems/$")) {
        return new Response(
          JSON.stringify({
            id: 77701,
            fields: {
              "System.Title": "Created Work Item",
              "System.State": "New",
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      return new Response(JSON.stringify({ ok: true, url: requestUrl }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    throw new Error(`Unexpected outbound fetch in E2E test harness: ${method} ${requestUrl}`);
  };

  globalThis.fetch = mockedFetch;

  return {
    recordedRequests,
    restore(): void {
      globalThis.fetch = originalFetch;
    },
  };
}

/**
 * @description Dynamically loads `AuthServerEntrypoint` after installing the `cloudflare:workers` shim.
 * @returns Promise resolving to the `AuthServerEntrypoint` constructor.
 */
export async function loadAuthServerEntrypoint(): Promise<typeof AuthServerEntrypoint> {
  installCloudflareWorkersRuntimeShim();
  const moduleExports = await import("../../src/workers/auth-server");
  return moduleExports.AuthServerEntrypoint;
}

/**
 * @description Dynamically loads the MCP Resource Server Worker default export after installing the `cloudflare:workers` shim.
 * @returns Promise resolving to the MCP Server Worker object with `.fetch(...)`.
 */
export async function loadMcpServerWorker(): Promise<typeof mcpServerDefaultExport> {
  installCloudflareWorkersRuntimeShim();
  const moduleExports = await import("../../src/workers/mcp-server");
  return moduleExports.default;
}

/**
 * @description Creates a fresh `AuthWorkerEnvironment` backed by an isolated `MockKeyValueNamespace`.
 * @param overrides Optional partial overrides for `AuthWorkerEnvironment`.
 * @returns Fresh `AuthWorkerEnvironment` instance.
 */
export function createAuthWorkerEnvironment(overrides: Partial<AuthWorkerEnvironment> = {}): AuthWorkerEnvironment {
  return {
    OAUTH_KV: new MockKeyValueNamespace(),
    OAUTH_ISSUER: DEFAULT_OAUTH_ISSUER_URL,
    MCP_RESOURCE_URL: DEFAULT_MCP_RESOURCE_URL,
    ...overrides,
  };
}

/**
 * @description Creates a `Service<AuthServerEntrypoint>` / `AuthorizationServerBinding` Service Binding stub
 * delegating `validateToken(resource, token)` directly to an in-process `AuthServerEntrypoint` instance.
 * @param authServerEntrypoint Instantiated `AuthServerEntrypoint` configured with `AuthWorkerEnvironment`.
 * @returns Service Binding stub compatible with `McpWorkerEnvironment.AUTH_SERVER`.
 */
export function createAuthServerServiceBinding(authServerEntrypoint: AuthServerEntrypoint): AuthorizationServerBinding<AuthenticatedUserProps> {
  return {
    validateToken(resource: string, token: string) {
      return authServerEntrypoint.validateToken(resource, token);
    },
  };
}

/**
 * @description Creates a fresh `McpWorkerEnvironment` backed by an isolated `MockD1Database` and wired to
 * an `AuthServerEntrypoint` via Service Binding `AUTH_SERVER`.
 * @param authServerEntrypoint Instantiated Authorization Server entrypoint.
 * @param overrides Optional partial overrides for `McpWorkerEnvironment`.
 * @returns Fresh `McpWorkerEnvironment` instance.
 */
export function createMcpWorkerEnvironment(authServerEntrypoint: AuthServerEntrypoint, overrides: Partial<McpWorkerEnvironment> = {}): McpWorkerEnvironment {
  return {
    AUTH_SERVER: createAuthServerServiceBinding(authServerEntrypoint),
    OAUTH_ISSUER: DEFAULT_OAUTH_ISSUER_URL,
    MCP_RESOURCE_URL: DEFAULT_MCP_RESOURCE_URL,
    DB: new MockD1Database(),
    AZURE_DEVOPS_ORG: DEFAULT_AZURE_DEVOPS_ORGANIZATION,
    PERSONAL_ACCESS_TOKEN: DEFAULT_AZURE_DEVOPS_TOKEN,
    MCP_ENABLED_TOOLSETS: "repos,wit,core,pipelines",
    TELEGRAM_BOT_TOKEN: "test-telegram-bot-token",
    TELEGRAM_CHAT_ID: "123456789",
    TELEGRAM_WEBHOOK_SECRET: "test-telegram-webhook-secret",
    ...overrides,
  };
}

/**
 * @description Proof Key for Code Exchange (PKCE `S256`) verifier and challenge pair.
 */
export interface ProofKeyForCodeExchangePair {
  /**
   * @description High-entropy secret verifier presented during token exchange.
   */
  codeVerifier: string;

  /**
   * @description Base64URL-encoded SHA-256 digest of `codeVerifier` sent to `/oauth/authorize`.
   */
  codeChallenge: string;
}

/**
 * @description Encodes raw bytes as unpadded Base64URL per RFC 4648 Section 5.
 * @param bytes Input byte array to encode.
 * @returns Unpadded Base64URL string.
 */
export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byteValue of bytes) {
    binary += String.fromCharCode(byteValue);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * @description Generates a fresh PKCE `S256` `codeVerifier` and `codeChallenge` pair using Web Crypto.
 * @returns Promise resolving to the generated `ProofKeyForCodeExchangePair`.
 */
export async function generateProofKeyForCodeExchangePair(): Promise<ProofKeyForCodeExchangePair> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const codeVerifier = encodeBase64Url(randomBytes);
  const digestBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  const codeChallenge = encodeBase64Url(new Uint8Array(digestBuffer));
  return {
    codeVerifier,
    codeChallenge,
  };
}

/**
 * @description Encodes an arbitrary UTF-8 string into the MCP `2026-07-28` `=?base64?<b64>?=` header sentinel format.
 * @param parameterValue Plain parameter value to encode.
 * @returns Encoded `=?base64?...?=` header string.
 */
export function encodeBase64ParameterSentinel(parameterValue: string): string {
  const utf8Bytes = new TextEncoder().encode(parameterValue);
  let binary = "";
  for (const byteValue of utf8Bytes) {
    binary += String.fromCharCode(byteValue);
  }
  return `=?base64?${btoa(binary)}?=`;
}

/**
 * @description Options configuring an end-to-end OAuth 2.1 authorization code + PKCE flow against `AuthServerEntrypoint`.
 */
export interface IssueOAuthTokenOptions {
  /**
   * @description Instantiated `AuthServerEntrypoint` handling `/oauth/authorize` and `/oauth/token`.
   */
  authServerEntrypoint: AuthServerEntrypoint;

  /**
   * @description Authorization Server issuer base URL (defaults to `DEFAULT_OAUTH_ISSUER_URL`).
   */
  issuerUrl?: string;

  /**
   * @description Client identifier URL (defaults to `DEFAULT_CLIENT_METADATA_URL`).
   */
  clientId?: string;

  /**
   * @description Redirect URI registered for the client (defaults to `DEFAULT_CLIENT_REDIRECT_URL`).
   */
  redirectUri?: string;

  /**
   * @description Canonical RFC 8707 resource URI (defaults to `DEFAULT_MCP_RESOURCE_URL`).
   */
  resourceUrl?: string;

  /**
   * @description Scopes requested and approved during interactive consent (defaults to `["mcp:read"]`).
   */
  scopes?: readonly string[];

  /**
   * @description Optional `OAUTH_ACCESS_SECRET` passphrase submitted on the consent form.
   */
  accessSecret?: string;

  /**
   * @description Optional CSRF `state` string echoed back on the authorization redirect.
   */
  state?: string;
}

/**
 * @description Issued OAuth 2.1 token payload returned by `issueOAuthTokenViaConsentFlow`.
 */
export interface IssuedOAuthTokenResult {
  /**
   * @description Bearer access token string.
   */
  accessToken: string;

  /**
   * @description Optional refresh token string issued when `offline_access` is granted.
   */
  refreshToken?: string;

  /**
   * @description Token type (`Bearer`).
   */
  tokenType: string;

  /**
   * @description Granted space-delimited scope string.
   */
  scope: string;

  /**
   * @description Parsed 302 redirect URL returned by `POST /oauth/authorize`.
   */
  authorizationRedirectUrl: URL;
}

/**
 * @description Extracts the `__Host-` or consent binding `Cookie` header pair from a `Set-Cookie` response header.
 * @param setCookieHeader Raw `Set-Cookie` header value returned by `GET /oauth/authorize`.
 * @returns Cookie `name=value` pair suitable for sending in a subsequent `Cookie` request header.
 * @throws Error if the `Set-Cookie` header is absent or malformed.
 */
export function extractCookieNameValue(setCookieHeader: string | null): string {
  if (!setCookieHeader) {
    throw new Error("Expected Set-Cookie header from /oauth/authorize consent response.");
  }
  const cookiePair = setCookieHeader.split(";")[0]?.trim();
  if (!cookiePair || !cookiePair.includes("=")) {
    throw new Error(`Invalid Set-Cookie header: ${setCookieHeader}`);
  }
  return cookiePair;
}

/**
 * @description Extracts the hidden `consentHandle` input value from the rendered `/oauth/authorize` HTML consent page.
 * @param consentHtml Rendered HTML body returned by `GET /oauth/authorize`.
 * @returns Unescaped `consentHandle` value.
 * @throws Error if the hidden `consentHandle` input cannot be located in the HTML.
 */
export function extractConsentHandleFromHtml(consentHtml: string): string {
  const match = consentHtml.match(/name="consentHandle"\s+value="([^"]+)"/);
  if (!match?.[1]) {
    throw new Error("Could not find hidden consentHandle input in rendered consent HTML.");
  }
  return match[1]
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/**
 * @description Drives a complete OAuth 2.1 Authorization Code + PKCE `S256` + CIMD + Consent UI flow against
 * `AuthServerEntrypoint`, returning the issued access token (and optional refresh token).
 * @param options Configuration for client metadata, scopes, resource, and consent secret.
 * @returns Promise resolving to the issued OAuth token bundle.
 * @throws Error when any OAuth authorization or token exchange step fails.
 */
export async function issueOAuthTokenViaConsentFlow(options: IssueOAuthTokenOptions): Promise<IssuedOAuthTokenResult> {
  const issuerUrl = options.issuerUrl ?? DEFAULT_OAUTH_ISSUER_URL;
  const clientId = options.clientId ?? DEFAULT_CLIENT_METADATA_URL;
  const redirectUri = options.redirectUri ?? DEFAULT_CLIENT_REDIRECT_URL;
  const resourceUrl = options.resourceUrl ?? DEFAULT_MCP_RESOURCE_URL;
  const scopes = options.scopes ?? ["mcp:read"];
  const state = options.state ?? "test-oauth-state";
  const { codeVerifier, codeChallenge } = await generateProofKeyForCodeExchangePair();

  const authorizeUrl = new URL(`${issuerUrl}/oauth/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("scope", scopes.join(" "));
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", resourceUrl);

  const consentGetResponse = await options.authServerEntrypoint.fetch(new Request(authorizeUrl.toString(), { method: "GET" }));
  if (consentGetResponse.status !== 200) {
    const errorHtml = await consentGetResponse.text();
    throw new Error(`GET /oauth/authorize failed with status ${consentGetResponse.status}: ${errorHtml}`);
  }

  const consentCookie = extractCookieNameValue(consentGetResponse.headers.get("set-cookie"));
  const consentHtml = await consentGetResponse.text();
  const consentHandle = extractConsentHandleFromHtml(consentHtml);

  const approvalForm = new URLSearchParams();
  approvalForm.set("consentHandle", consentHandle);
  approvalForm.set("decision", "approve");
  for (const scopeValue of scopes) {
    approvalForm.append("scope", scopeValue);
  }
  if (options.accessSecret !== undefined) {
    approvalForm.set("accessSecret", options.accessSecret);
  }

  const consentPostResponse = await options.authServerEntrypoint.fetch(
    new Request(`${issuerUrl}/oauth/authorize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Cookie": consentCookie,
      },
      body: approvalForm.toString(),
    }),
  );

  if (consentPostResponse.status !== 302) {
    const errorText = await consentPostResponse.text();
    throw new Error(`POST /oauth/authorize failed with status ${consentPostResponse.status}: ${errorText}`);
  }

  const locationHeader = consentPostResponse.headers.get("location");
  if (!locationHeader) {
    throw new Error("POST /oauth/authorize 302 redirect did not include Location header.");
  }

  const authorizationRedirectUrl = new URL(locationHeader);
  const authorizationCode = authorizationRedirectUrl.searchParams.get("code");
  if (!authorizationCode) {
    throw new Error(`Authorization redirect missing 'code' parameter: ${locationHeader}`);
  }

  const tokenForm = new URLSearchParams();
  tokenForm.set("grant_type", "authorization_code");
  tokenForm.set("code", authorizationCode);
  tokenForm.set("redirect_uri", redirectUri);
  tokenForm.set("client_id", clientId);
  tokenForm.set("code_verifier", codeVerifier);
  tokenForm.set("resource", resourceUrl);

  const tokenResponse = await options.authServerEntrypoint.fetch(
    new Request(`${issuerUrl}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: tokenForm.toString(),
    }),
  );

  if (tokenResponse.status !== 200) {
    const tokenErrorBody = await tokenResponse.text();
    throw new Error(`POST /oauth/token failed with status ${tokenResponse.status}: ${tokenErrorBody}`);
  }

  const tokenPayload = (await tokenResponse.json()) as {
    access_token: string;
    refresh_token?: string;
    token_type: string;
    scope?: string;
  };

  return {
    accessToken: tokenPayload.access_token,
    refreshToken: tokenPayload.refresh_token,
    tokenType: tokenPayload.token_type,
    scope: tokenPayload.scope ?? "",
    authorizationRedirectUrl,
  };
}

/**
 * @description Options for constructing a standard MCP `2026-07-28` `POST /mcp` JSON-RPC request.
 */
export interface CreateMcpPostRequestOptions {
  /**
   * @description Target MCP endpoint URL (defaults to `DEFAULT_MCP_RESOURCE_URL`).
   */
  requestUrl?: string;

  /**
   * @description Bearer access token placed in the `Authorization` header when provided.
   */
  accessToken?: string;

  /**
   * @description JSON-RPC method name placed in `Mcp-Method` header (unless omitted) and payload.
   */
  method?: string;

  /**
   * @description JSON-RPC request identifier (defaults to `"request-1"`).
   */
  requestId?: string | number | null;

  /**
   * @description Protocol version value placed in `MCP-Protocol-Version` header and `_meta`.
   */
  protocolVersion?: string;

  /**
   * @description Tool name placed in `Mcp-Name` header when calling `tools/call`.
   */
  toolNameHeader?: string;

  /**
   * @description Optional `Mcp-Param-project` header value.
   */
  projectHeader?: string;

  /**
   * @description Optional `Origin` header value.
   */
  originHeader?: string;

  /**
   * @description Explicit HTTP `Host` header value (defaults to `"localhost:8787"`).
   */
  hostHeader?: string;

  /**
   * @description Explicit `Content-Type` header value (defaults to `"application/json"`).
   */
  contentType?: string;

  /**
   * @description Client capabilities object placed in `params._meta["io.modelcontextprotocol/clientCapabilities"]`.
   */
  clientCapabilities?: Record<string, unknown>;

  /**
   * @description Additional JSON-RPC `params` fields (such as `name`, `arguments`, `inputResponses`, `requestState`).
   */
  parameters?: Record<string, unknown>;

  /**
   * @description Optional raw request body string overriding serialized JSON-RPC payload.
   */
  rawBody?: string;

  /**
   * @description Additional HTTP headers merged onto the request.
   */
  extraHeaders?: Record<string, string>;

  /**
   * @description When true, omits `MCP-Protocol-Version` header.
   */
  omitProtocolVersionHeader?: boolean;

  /**
   * @description When true, omits `Mcp-Method` header.
   */
  omitMcpMethodHeader?: boolean;

  /**
   * @description When true, omits `Mcp-Name` header.
   */
  omitMcpNameHeader?: boolean;

  /**
   * @description When true, omits `params._meta` from the JSON-RPC payload.
   */
  omitMeta?: boolean;
}

/**
 * @description Builds a standard MCP `2026-07-28` `POST /mcp` Web Request with explicit `Host` header
 * (required in Node because `new Request(...)` does not synthesize a `Host` header automatically).
 * @param options Request construction options.
 * @returns Configured Web `Request` targeting `/mcp`.
 */
export function createMcpPostRequest(options: CreateMcpPostRequestOptions): Request {
  const requestUrl = options.requestUrl ?? DEFAULT_MCP_RESOURCE_URL;
  const parsedUrl = new URL(requestUrl);
  const protocolVersion = options.protocolVersion ?? "2026-07-28";
  const method = options.method ?? "server/discover";

  const headers = new Headers();
  headers.set("Host", options.hostHeader ?? parsedUrl.host);
  headers.set("Content-Type", options.contentType ?? "application/json");
  headers.set("Accept", "application/json, text/event-stream");

  if (options.accessToken !== undefined) {
    headers.set("Authorization", `Bearer ${options.accessToken}`);
  }
  if (!options.omitProtocolVersionHeader) {
    headers.set("MCP-Protocol-Version", protocolVersion);
  }
  if (!options.omitMcpMethodHeader) {
    headers.set("Mcp-Method", method);
  }
  if (!options.omitMcpNameHeader && options.toolNameHeader !== undefined) {
    headers.set("Mcp-Name", options.toolNameHeader);
  }
  if (options.projectHeader !== undefined) {
    headers.set("Mcp-Param-project", options.projectHeader);
  }
  if (options.originHeader !== undefined) {
    headers.set("Origin", options.originHeader);
  }
  if (options.extraHeaders) {
    for (const [headerName, headerValue] of Object.entries(options.extraHeaders)) {
      headers.set(headerName, headerValue);
    }
  }

  let bodyText: string;
  if (options.rawBody !== undefined) {
    bodyText = options.rawBody;
  } else {
    const requestParameters: Record<string, unknown> = {
      ...(options.parameters ?? {}),
    };

    if (!options.omitMeta) {
      requestParameters._meta = {
        "io.modelcontextprotocol/protocolVersion": protocolVersion,
        "io.modelcontextprotocol/clientInfo": { name: "VerifyHarness", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": options.clientCapabilities ?? {},
      };
    }

    bodyText = JSON.stringify({
      jsonrpc: "2.0",
      id: options.requestId === undefined ? "request-1" : options.requestId,
      method,
      params: requestParameters,
    });
  }

  return new Request(requestUrl, {
    method: "POST",
    headers,
    body: bodyText,
  });
}

/**
 * @description Options for constructing a legacy MCP `2025-11-25` `POST /mcp` JSON-RPC request
 * without `2026-07-28` `_meta` envelopes or `Mcp-Method` / `Mcp-Name` / `Mcp-Param-*` headers.
 */
export interface CreateLegacyMcpPostRequestOptions {
  /**
   * @description Target MCP endpoint URL (defaults to `DEFAULT_MCP_RESOURCE_URL`).
   */
  requestUrl?: string;

  /**
   * @description Bearer access token placed in the `Authorization` header when provided.
   */
  accessToken?: string;

  /**
   * @description JSON-RPC method name (defaults to `"initialize"`).
   */
  method?: string;

  /**
   * @description JSON-RPC request identifier (defaults to `"legacy-request-1"`, omitted when `isNotification` is true).
   */
  requestId?: string | number | null;

  /**
   * @description Optional `MCP-Protocol-Version` HTTP header sent on post-initialize requests.
   */
  protocolVersionHeader?: string;

  /**
   * @description Explicit `Accept` header value (defaults to `"application/json, text/event-stream"`).
   */
  acceptHeader?: string;

  /**
   * @description When true, omits the `Accept` header completely.
   */
  omitAcceptHeader?: boolean;

  /**
   * @description Explicit `Content-Type` header value (defaults to `"application/json"`).
   */
  contentType?: string;

  /**
   * @description Optional `Origin` header value.
   */
  originHeader?: string;

  /**
   * @description Explicit HTTP `Host` header value (defaults to `"localhost:8787"`).
   */
  hostHeader?: string;

  /**
   * @description Optional JSON-RPC `params` payload.
   */
  parameters?: Record<string, unknown>;

  /**
   * @description When true, omits `id` so the message is formatted as a JSON-RPC notification.
   */
  isNotification?: boolean;

  /**
   * @description Optional raw request body string overriding serialized JSON-RPC payload.
   */
  rawBody?: string;

  /**
   * @description Additional HTTP headers merged onto the request.
   */
  extraHeaders?: Record<string, string>;
}

/**
 * @description Builds a standard MCP `2025-11-25` `POST /mcp` Web Request without `2026-07-28` `_meta` envelopes
 * or custom `Mcp-*` mirror headers.
 * @param options Legacy request construction options.
 * @returns Configured Web `Request` targeting `/mcp`.
 */
export function createLegacyMcpPostRequest(options: CreateLegacyMcpPostRequestOptions): Request {
  const requestUrl = options.requestUrl ?? DEFAULT_MCP_RESOURCE_URL;
  const parsedUrl = new URL(requestUrl);
  const method = options.method ?? "initialize";

  const headers = new Headers();
  headers.set("Host", options.hostHeader ?? parsedUrl.host);
  headers.set("Content-Type", options.contentType ?? "application/json");
  if (!options.omitAcceptHeader) {
    headers.set("Accept", options.acceptHeader ?? "application/json, text/event-stream");
  }

  if (options.accessToken !== undefined) {
    headers.set("Authorization", `Bearer ${options.accessToken}`);
  }
  if (options.protocolVersionHeader !== undefined) {
    headers.set("MCP-Protocol-Version", options.protocolVersionHeader);
  }
  if (options.originHeader !== undefined) {
    headers.set("Origin", options.originHeader);
  }
  if (options.extraHeaders) {
    for (const [headerName, headerValue] of Object.entries(options.extraHeaders)) {
      headers.set(headerName, headerValue);
    }
  }

  let bodyText: string;
  if (options.rawBody !== undefined) {
    bodyText = options.rawBody;
  } else {
    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
    };

    if (!options.isNotification) {
      payload.id = options.requestId === undefined ? "legacy-request-1" : options.requestId;
    }

    if (options.parameters !== undefined) {
      payload.params = options.parameters;
    }

    bodyText = JSON.stringify(payload);
  }

  return new Request(requestUrl, {
    method: "POST",
    headers,
    body: bodyText,
  });
}

/**
 * @description Parsed JSON-RPC response envelope returned by `parseMcpResponseBody`.
 */
export interface JsonRpcResponseEnvelope {
  /**
   * @description JSON-RPC protocol version (`"2.0"`).
   */
  jsonrpc: string;

  /**
   * @description Echoed request identifier or `null` when unavailable.
   */
  id: string | number | null;

  /**
   * @description Successful JSON-RPC result payload when present.
   */
  result?: Record<string, unknown>;

  /**
   * @description JSON-RPC error object when the request failed.
   */
  error?: {
    /**
     * @description Normative JSON-RPC or MCP error code.
     */
    code: number;

    /**
     * @description Human-readable error message.
     */
    message: string;

    /**
     * @description Optional structured error details (`supported`, `requiredCapabilities`, etc.).
     */
    data?: Record<string, unknown>;
  };
}

/**
 * @description Parses an MCP HTTP response formatted as either `application/json` or request-scoped `text/event-stream` (`data: {...}`).
 * @param response HTTP Response returned by `/mcp`.
 * @returns Promise resolving to the parsed JSON-RPC response envelope.
 * @throws Error if the response contains neither valid JSON nor an SSE `data:` JSON-RPC frame.
 */
export async function parseMcpResponseBody(response: Response): Promise<JsonRpcResponseEnvelope> {
  const contentType = response.headers.get("content-type") ?? "";
  const rawText = await response.text();

  if (contentType.includes("text/event-stream")) {
    const dataLines = rawText
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0);

    for (let index = dataLines.length - 1; index >= 0; index--) {
      try {
        return JSON.parse(dataLines[index]) as JsonRpcResponseEnvelope;
      } catch {
        // Continue inspecting earlier SSE data frames if trailing frame is not JSON.
      }
    }

    throw new Error(`No JSON-RPC payload found in SSE response body: ${rawText}`);
  }

  return JSON.parse(rawText) as JsonRpcResponseEnvelope;
}

/**
 * @description Test keypair and JWKS helper for signing RS256 Cloudflare Access JWT assertions.
 */
export interface CloudflareAccessTestKeyPair {
  /**
   * @description Key identifier embedded into JWT headers and the JWKS document.
   */
  kid: string;

  /**
   * @description RSA private CryptoKey used to sign test Access JWTs.
   */
  privateKey: CryptoKey;

  /**
   * @description Public JWK payload served at `/cdn-cgi/access/certs`.
   */
  publicJwk: JsonWebKey & { kid: string; alg: string; use: string };
}

/**
 * @description Encodes raw UTF-8 text or binary bytes as unpadded base64url.
 * @param input String or `Uint8Array` to encode.
 * @returns Unpadded base64url string.
 */
function encodeBase64UrlTest(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byteValue of bytes) {
    binary += String.fromCharCode(byteValue);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * @description Generates an ephemeral RS256 RSA-2048 keypair and public JWK for Cloudflare Access JWT testing.
 * @param kid Key identifier string (defaults to `'test-cf-access-key-1'`).
 * @returns Promise resolving to `CloudflareAccessTestKeyPair`.
 */
export async function createCloudflareAccessTestKeyPair(kid = "test-cf-access-key-1"): Promise<CloudflareAccessTestKeyPair> {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const exportedPublicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
  return {
    kid,
    privateKey: keyPair.privateKey,
    publicJwk: {
      ...exportedPublicJwk,
      kid,
      alg: "RS256",
      use: "sig",
    },
  };
}

/**
 * @description Signs a Cloudflare Access JWT assertion using an ephemeral RS256 test private key.
 * @param keyPair Ephemeral test keypair created by `createCloudflareAccessTestKeyPair`.
 * @param claims Claims object (`iss`, `aud`, `exp`, `nbf`, `email`, `sub`).
 * @returns Promise resolving to the compact JWS string.
 */
export async function signCloudflareAccessTestJwt(keyPair: CloudflareAccessTestKeyPair, claims: Record<string, unknown>): Promise<string> {
  const encodedHeader = encodeBase64UrlTest(
    JSON.stringify({
      alg: "RS256",
      kid: keyPair.kid,
      typ: "JWT",
    }),
  );
  const encodedPayload = encodeBase64UrlTest(JSON.stringify(claims));
  const signingInput = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
  const signatureBuffer = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, keyPair.privateKey, signingInput);
  const encodedSignature = encodeBase64UrlTest(new Uint8Array(signatureBuffer));
  return `${encodedHeader}.${encodedPayload}.${encodedSignature}`;
}
