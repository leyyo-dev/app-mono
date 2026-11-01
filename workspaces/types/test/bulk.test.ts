import { describe, expect, expectTypeOf, it } from 'vitest';
import type { BulkEntry, BulkRequestBody, BulkResponseBody, BulkResult } from '@leyyo/app-types';

describe('[1.1] bulk types', () => {
  it('[1.1.1] a request is entries by key, an answer results by the same keys', () => {
    const request: BulkRequestBody = {
      order: { method: 'GET', path: '/orders/7', query: { expand: ['lines'] } },
    };
    expectTypeOf(request['order']).toEqualTypeOf<BulkEntry | undefined>();
    expectTypeOf<BulkResponseBody['order']>().toEqualTypeOf<BulkResult>();
    expect(request['order']?.query).toEqual({ expand: ['lines'] });
  });
});
