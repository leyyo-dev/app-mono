import './guard.ts';
import './literals.ts';
import { testResets } from '@leyyo/core';
import { configChanges } from './config-changes.ts';
import { settingsChanges } from './settings-changes.ts';

export {
  CHANGE_AUDIT_LIMIT,
  type ChangeApplier,
  type ChangeAuditEntry,
  type ChangeOptions,
  type ChangeResult,
  type ChangeValues,
  type MaskedChanges,
  type RemoteValuesSource,
  type SchemaField,
  type SchemaSection,
} from './change-applier.ts';
export { ChangeOutcomeItems, type ChangeOutcome } from './change-outcome.ts';
export { ConfigChangeRefusedError } from './change-refused.error.ts';
export { ConfigChangeRolledBackError } from './change-rolled-back.error.ts';
export { ConfigChangeTimeoutError } from './change-timeout.error.ts';
export { ConfigChangesConfig } from './config/changes.config.ts';
export { configChanges } from './config-changes.ts';
export { settingsChanges, type SettingsChangeApplier } from './settings-changes.ts';

// Back to the start in a test: testResets.$testRun().
testResets.register('leyyo.config.changes', () => {
  configChanges.$testReset();
  settingsChanges.$testReset();
});
