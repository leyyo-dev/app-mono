import { describe, expect, it } from 'vitest';
import { ConfigServerUnavailableError } from '@leyyo/app-config-client';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class has an en text (the leyyo `txt` rule); the package has no literals.
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[2.1] en texts', () => {
  it('[2.1.1] every error class has a text', () => {
    expect(Object.keys(texts['leyyo.config.error'] ?? {})).toEqual([
      ConfigServerUnavailableError.name,
    ]);
  });
});
