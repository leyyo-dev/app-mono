import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DeveloperError,
  Field,
  packageAssets,
  packageGuard,
  Sealed,
  Settings,
  settings,
} from '@leyyo/core';
import { ConfigChangeRefusedError, settingsChanges } from '@leyyo/app-config';

@Settings('test.settings.WorkerSettings')
class WorkerSettings {
  @Field('integer') batchSize = 500;
  @Field('integer') pauseMs = 0;
  @Field('integer') @Sealed() threads = 4;
}

let root = '';

function write(value: unknown): void {
  const dir = join(root, 'app', 'assets', 'settings');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'default.json'), JSON.stringify(value));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'leyyo-settings-changes-'));
  packageGuard.register('@test/worker', pathToFileURL(join(root, 'package', 'guard.js')).href);
  packageAssets.useAppDir(join(root, 'app', 'assets'));
});

afterEach(() => {
  settings.$testReset();
  settingsChanges.$testReset();
  packageAssets.$testReset();
  packageGuard.$testReset('@test/worker');
  rmSync(root, { recursive: true, force: true });
});

describe('[2.1] settings while running', () => {
  it('[2.1.1] a settings server wins over the files at the start', async () => {
    write({ 'test.settings.WorkerSettings': { batchSize: 100 } });
    settings.load();
    settingsChanges.useRemote({
      name: 'server',
      load: () => Promise.resolve({ 'test.settings.WorkerSettings': { batchSize: 50 } }),
    });
    await settingsChanges.loadRemote();
    expect(settings.get(WorkerSettings).batchSize).toBe(50);
  });

  it('[2.1.2] a change reaches the fields someone listens to; sealed ones are dropped', async () => {
    settings.load();
    const seen: unknown[] = [];
    settings.onChange(WorkerSettings, (changes) => {
      seen.push(changes);
    });
    const [result] = await settingsChanges.apply(
      { 'test.settings.WorkerSettings': { batchSize: 300, threads: 8 } },
      { actor: 'ops', reason: 'load test' },
    );
    expect(result?.outcome).toBe('applied');
    expect(settings.get(WorkerSettings)).toMatchObject({ batchSize: 300, threads: 4 });
    expect(seen).toEqual([{ batchSize: { previous: 500, next: 300 } }]);
    expect(settingsChanges.audit.at(-1)).toMatchObject({ actor: 'ops', reason: 'load test' });
  });

  it('[2.1.3] unknown sections, unknown fields and values that do not fit are refused', async () => {
    settings.load();
    settings.onChange(WorkerSettings);
    const results = await settingsChanges.apply(
      { 'test.settings.Nope': { a: 1 }, 'test.settings.WorkerSettings': { nope: 1 } },
      { actor: 'ops' },
    );
    expect(results.map((r) => r.outcome)).toEqual(['refused', 'refused']);
    const [invalid] = await settingsChanges.apply(
      { 'test.settings.WorkerSettings': { batchSize: 'x' } },
      { actor: 'ops' },
    );
    expect(invalid?.error).toBeInstanceOf(ConfigChangeRefusedError);
    expect(settings.get(WorkerSettings).batchSize).toBe(500);
  });

  it('[2.1.4] a failing listener rolls the change back', async () => {
    settings.load();
    settings.onChange(WorkerSettings, 'batchSize', (next) => {
      if (next === 1) {
        throw new DeveloperError('test.refused', 'refused', {});
      }
    });
    const [result] = await settingsChanges.apply(
      { 'test.settings.WorkerSettings': { batchSize: 1 } },
      { actor: 'ops' },
    );
    expect(result?.outcome).toBe('rolled-back');
    expect(settings.get(WorkerSettings).batchSize).toBe(500);
    expect(settingsChanges.audit.at(-1)?.outcome).toBe('rolled-back');
  });

  it('[2.1.5] a changed file is applied to the fields that listen while watching', async () => {
    write({ 'test.settings.WorkerSettings': { batchSize: 100, pauseMs: 1 } });
    settings.load();
    settings.onChange(WorkerSettings, 'batchSize');
    const stop = settingsChanges.watch();
    // The file watcher needs a moment before it sees changes, more under a loaded test run.
    await new Promise((resolve) => setTimeout(resolve, 100));
    write({ 'test.settings.WorkerSettings': { batchSize: 70, pauseMs: 2 } });
    for (
      let waited = 0;
      waited < 3000 && settings.get(WorkerSettings).batchSize !== 70;
      waited += 50
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    stop();
    expect(settings.get(WorkerSettings)).toMatchObject({ batchSize: 70, pauseMs: 1 });
    expect(settingsChanges.audit.at(-1)?.actor).toBe('file');
  });
});
