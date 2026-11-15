import { describe, expect, it } from 'vitest';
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
  it('[3.1.1] every literal is registered under its FQN and has a text for each value', () => {
    expect(resolveType('leyyo.config.ChangeOutcome').name).toBe('leyyo.config.ChangeOutcome');
    expect(Object.keys(texts['leyyo.config.ChangeOutcome'] ?? {}).sort()).toEqual(
      [...ChangeOutcomeItems].sort(),
    );
  });

  it('[3.1.2] every error class has a text', () => {
    const classes = [
      ConfigChangeRefusedError,
      ConfigChangeRolledBackError,
      ConfigChangeTimeoutError,
    ];
    expect(Object.keys(texts['leyyo.config.error'] ?? {}).sort()).toEqual(
      classes.map((c) => c.name).sort(),
    );
  });
});
