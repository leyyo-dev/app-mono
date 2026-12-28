import type { BulkResponseBody } from '@leyyo/app-types';
import { DeveloperError, Fqn, NoInput, RawOutput, type HandlerContext } from '@leyyo/core';
import { Post, Status } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST } from '@leyyo/server';
import { BULK_PATH, bulkRunner } from './bulk-runner.ts';
import { FQN } from './leyyo/namespace.ts';

/**
 * `POST /{basic-name}/bulk`: several requests of the service in one, entries by key, answered
 * with the results by the same keys (200 for a valid body, also when entries fail; each result has its own status).
 */
// A route of Leyyo (`leyyo.` FQN): it needs no security of its own, each entry passes the
// security of the route it names when it is replayed.
@Controller({ path: BULK_PATH, hasOwnSecurity: true })
@Fqn(FQN)
export class BulkController {
  /**
   * Runs the entries of the body.
   * @throws {BulkBodyInvalidError} when the body is not entries by key.
   * @throws {BulkTooLargeError} when there are more than `BULK_MAX_ENTRIES` entries.
   */
  @Post()
  @Status(200)
  @NoInput()
  @RawOutput()
  run(_input: undefined, ctx?: HandlerContext): Promise<BulkResponseBody> {
    const request = ctx?.find(HTTP_REQUEST);
    if (request === undefined) {
      throw new DeveloperError(
        'leyyo.bulk.no-request',
        'The bulk endpoint was called without an HTTP request',
        {
          target: 'BulkController.run',
          hint: 'The bulk endpoint replays its entries through the HTTP request it came with; it runs only as an HTTP route of @leyyo/server.',
          fix: "Send POST /{basic-name}/bulk over HTTP (in a test: app.inject({ method: 'POST', path: '/{basic-name}/bulk', body })), never call BulkController.run directly or through app.call(...).",
        },
      );
    }
    return bulkRunner.run(request);
  }
}
