import { describe, expectTypeOf, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import type { BulkEntry, BulkRequestBody, BulkResponseBody, BulkResult } from '@leyyo/app-types';

describe('[1.1] bulk types', () => {
  test('[1.1.1] a request is entries by key, an answer results by the same keys', () => {
    const request: BulkRequestBody = {
      order: { method: 'GET', path: '/orders/7', query: { expand: ['lines'] } },
    };
    expectTypeOf(request['order']).toEqualTypeOf<BulkEntry | undefined>();
    expectTypeOf<BulkResponseBody['order']>().toEqualTypeOf<BulkResult>();
    testMatch.same(request['order']?.query, { expand: ['lines'] });
  });
});
