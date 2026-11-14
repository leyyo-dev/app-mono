import { describe, expect, it } from 'vitest';
import {
  ComponentStatusItems,
  HealthCheckTimeoutError,
  HealthStatusItems,
  InfoDependenciesItems,
  MetricsUnauthorizedError,
  ServiceStageItems,
} from '@leyyo/app-infra';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[5.1] en texts', () => {
  it('[5.1.1] every literal value has a text', () => {
    for (const [fqn, items] of [
      ['leyyo.infra.HealthStatus', HealthStatusItems],
      ['leyyo.infra.ComponentStatus', ComponentStatusItems],
      ['leyyo.infra.InfoDependencies', InfoDependenciesItems],
      ['leyyo.infra.ServiceStage', ServiceStageItems],
    ] as const) {
      for (const value of items) {
        expect(texts[fqn]?.[value], `${fqn}.${value}`).toBeTypeOf('string');
      }
    }
  });

  it('[5.1.2] every error class has a text', () => {
    const errors = texts['leyyo.infra.error'] ?? {};
    for (const cls of [HealthCheckTimeoutError, MetricsUnauthorizedError]) {
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
  });
});
