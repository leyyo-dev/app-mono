import { afterEach, beforeEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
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
  logger,
} from '@leyyo/core';
import { ConfigChangeRefusedError, settingsChanges } from '@leyyo/app-config';

@Settings('test.settings.WorkerSettings')
class WorkerSettings {
  @Field('leyyo.core.Integer')
  batchSize = 500;
  @Field('leyyo.core.Integer')
  pauseMs = 0;
  @Field('leyyo.core.Integer')
  @Sealed()
  threads = 4;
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

describe('settings while running', () => {
  test('[app-t64] a settings server wins over the files at the start', async () => {
    write({ 'test.settings.WorkerSettings': { batchSize: 100 } });
    settings.load();
    settingsChanges.useRemote({
      name: 'server',
      load: () => Promise.resolve({ 'test.settings.WorkerSettings': { batchSize: 50 } }),
    });
    await settingsChanges.loadRemote();
    assert.equal(settings.get(WorkerSettings).batchSize, 50);
  });

  test('[app-t65] a change reaches the fields someone listens to; sealed ones are dropped', async () => {
    const records = logger.$testCapture();
    settings.load();
    const seen: unknown[] = [];
    settings.onChange(WorkerSettings, (changes) => {
      seen.push(changes);
    });
    const [result] = await settingsChanges.apply(
      { 'test.settings.WorkerSettings': { batchSize: 300, threads: 8 } },
      { actor: 'ops', reason: 'load test' },
    );
    assert.equal(result?.outcome, 'applied');
    testMatch.like(settings.get(WorkerSettings), { batchSize: 300, threads: 4 });
    testMatch.same(seen, [{ batchSize: { previous: 500, next: 300 } }]);
    testMatch.like(records.findLast((r) => r.message === 'changed while running')?.fields, {
      actor: 'ops',
      reason: 'load test',
    });
  });

  test('[app-t66] unknown sections, unknown fields and values that do not fit are refused', async () => {
    settings.load();
    settings.onChange(WorkerSettings);
    const results = await settingsChanges.apply(
      { 'test.settings.Nope': { a: 1 }, 'test.settings.WorkerSettings': { nope: 1 } },
      { actor: 'ops' },
    );
    testMatch.same(
      results.map((r) => r.outcome),
      ['refused', 'refused'],
    );
    const [invalid] = await settingsChanges.apply(
      { 'test.settings.WorkerSettings': { batchSize: 'x' } },
      { actor: 'ops' },
    );
    assert.ok(invalid?.error instanceof ConfigChangeRefusedError);
    assert.equal(settings.get(WorkerSettings).batchSize, 500);
  });

  test('[app-t67] a failing listener rolls the change back', async () => {
    const records = logger.$testCapture();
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
    assert.equal(result?.outcome, 'rolled-back');
    assert.equal(settings.get(WorkerSettings).batchSize, 500);
    assert.ok(records.findLast((r) => r.message === 'change rolled back'));
  });

  test('[app-t68] a changed file is applied to the fields that listen while watching', async () => {
    const records = logger.$testCapture();
    write({ 'test.settings.WorkerSettings': { batchSize: 100, pauseMs: 1 } });
    settings.load();
    settings.onChange(WorkerSettings, 'batchSize');
    const stop = settingsChanges.watch();
    onTestFinished(stop);
    // The file watcher needs a moment before it sees changes, more under a loaded test run: the
    // file is written again until the change arrives.
    await vi.waitFor(
      () => {
        write({ 'test.settings.WorkerSettings': { batchSize: 70, pauseMs: 2 } });
        assert.equal(settings.get(WorkerSettings).batchSize, 70);
      },
      { timeout: 3000, interval: 100 },
    );
    testMatch.like(settings.get(WorkerSettings), { batchSize: 70, pauseMs: 1 });
    assert.equal(
      records.findLast((r) => r.message === 'changed while running')?.fields?.['actor'],
      'file',
    );
  });
});
