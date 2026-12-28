import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { resolveType } from '@leyyo/core';
import {
  ConfigChangeOutcomeItems,
  ConfigChangeRefusedError,
  ConfigChangeRolledBackError,
  ConfigChangeTimeoutError,
  SecretFormatError,
  SecretReadError,
  SecretTimeoutError,
} from '@leyyo/app-config';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[app-t69] every literal is registered under its FQN and has a text for each value', () => {
    assert.equal(
      resolveType('leyyo.config.ConfigChangeOutcome').name,
      'leyyo.config.ConfigChangeOutcome',
    );
    testMatch.same(
      Object.keys(texts['leyyo.config.ConfigChangeOutcome'] ?? {}).sort(),
      [...ConfigChangeOutcomeItems].sort(),
    );
  });

  test('[app-t70] every error class has a text', () => {
    const classes = [
      ConfigChangeRefusedError,
      ConfigChangeRolledBackError,
      ConfigChangeTimeoutError,
      SecretFormatError,
      SecretReadError,
      SecretTimeoutError,
    ];
    testMatch.same(
      Object.keys(texts['leyyo.config.error'] ?? {}).sort(),
      classes.map((c) => c.name).sort(),
    );
  });
});
