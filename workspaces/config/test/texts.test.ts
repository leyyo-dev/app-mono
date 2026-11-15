import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { resolveType } from '@leyyo/core';
import {
  ChangeOutcomeItems,
  ConfigChangeRefusedError,
  ConfigChangeRolledBackError,
  ConfigChangeTimeoutError,
} from '@leyyo/app-config';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[3.1] en texts', () => {
  test('[3.1.1] every literal is registered under its FQN and has a text for each value', () => {
    assert.equal(resolveType('leyyo.config.ChangeOutcome').name, 'leyyo.config.ChangeOutcome');
    testMatch.same(
      Object.keys(texts['leyyo.config.ChangeOutcome'] ?? {}).sort(),
      [...ChangeOutcomeItems].sort(),
    );
  });

  test('[3.1.2] every error class has a text', () => {
    const classes = [
      ConfigChangeRefusedError,
      ConfigChangeRolledBackError,
      ConfigChangeTimeoutError,
    ];
    testMatch.same(
      Object.keys(texts['leyyo.config.error'] ?? {}).sort(),
      classes.map((c) => c.name).sort(),
    );
  });
});
