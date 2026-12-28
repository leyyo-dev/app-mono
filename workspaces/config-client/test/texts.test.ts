import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { ConfigServerAnswerError, ConfigServerUnavailableError } from '@leyyo/app-config-client';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class has an en text (the leyyo `txt` rule); the package has no literals.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[app-t50] every error class has a text', () => {
    testMatch.same(Object.keys(texts['leyyo.config.error'] ?? {}), [
      ConfigServerUnavailableError.name,
      ConfigServerAnswerError.name,
    ]);
  });
});
