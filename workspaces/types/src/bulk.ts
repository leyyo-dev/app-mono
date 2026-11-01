/** One request inside a bulk request. Empty fields may be left out. */
export interface BulkEntry {
  /** `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. */
  method: string;
  /** The path after the service's context path, e.g. `/orders/7`. */
  path: string;
  query?: Record<string, (string | number)[]>;
  /** Only the entry's own headers; the bulk request's headers are inherited. */
  headers?: Record<string, string>;
  /** The JSON body of a `POST`, `PUT` or `PATCH`. */
  body?: unknown;
}

/** The answer to one entry; an entry that failed fails alone. */
export interface BulkResult {
  status: number;
  statusMessage: string;
  /** A list only for headers that are sent once per value: `Set-Cookie`. */
  headers: Record<string, string | string[]>;
  /** The JSON body, the text of a text answer, the error body of an error, or `null`. */
  body: unknown;
}

/** Body of `POST /{basic-name}/bulk`: entries by key. */
export type BulkRequestBody = Record<string, BulkEntry>;

/** Answer of `POST /{basic-name}/bulk`: results by the same keys. */
export type BulkResponseBody = Record<string, BulkResult>;
