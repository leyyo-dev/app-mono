import { describe, expect, it } from 'vitest';
import { BulkBodyInvalidError, BulkTooLargeError, NestedBulkError } from '@leyyo/app-bulk';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[2.1] en texts', () => {
  it('[2.1.1] every error class has a text', () => {
    const errors = texts['leyyo.bulk.error'] ?? {};
    for (const cls of [BulkBodyInvalidError, BulkTooLargeError, NestedBulkError]) {
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
  });
});
