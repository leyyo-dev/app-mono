import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import type { ServiceDeclaration, ServiceHubArea } from '@leyyo/app-types';
import { config, hub, hubSigning, logger, runtimeInfo, systemInfo } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { hubAreas, type LoggerLevelsTarget } from '@leyyo/app-hub';

hubAreas.service();

const CHANNEL = 'service.declared';
const MINUTE_MS = 60_000;
const SETTINGS = {
  HUB_SERVICE_APPLICATION: 'billing',
  HUB_SERVICE_COMPONENT: 'api',
  HUB_SERVICE_ENVIRONMENT: 'prod-eu',
};

/** Starts the hub with these settings; answers its central side. */
async function start(settings: Record<string, string>): Promise<MemoryHub> {
  config.load({ sources: [testTool.source(settings, 'env')] });
  const central = MemoryHub.create();
  hub.use(central.transport());
  await hub.start();
  return central;
}

/** What was announced so far. */
function announced(central: MemoryHub): ServiceDeclaration[] {
  return central.sent.filter((s) => s.channel === CHANNEL).map((s) => s.data as ServiceDeclaration);
}

beforeEach(() => {
  runtimeInfo.use({
    name: '@acme/billing-api',
    version: '1.4.0',
    instance: 'billing-7d9f',
    pid: 7,
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await hub.stop();
  hubAreas.$testReset();
  hub.$testReset();
  runtimeInfo.$testReset();
});

describe('the service area of the hub', () => {
  test('[app-t307] the service says who it is at start: its codes, its process and its version', async () => {
    const central = await start({ ...SETTINGS, HUB_SERVICE_NAME: 'Billing API' });
    testMatch.like(announced(central), [
      {
        service: 'billing-api',
        application: 'billing',
        component: 'api',
        environment: 'prod-eu',
        instance: 'billing-7d9f:7',
        startedAt: systemInfo.startedAt.toISOString(),
        name: 'Billing API',
        serviceVersion: '1.4.0',
      },
    ]);
    assert.equal(central.consumed.size, 0);
  });

  test('[app-t308] without a code nothing is announced, a warning names what is missing and the start goes on', async () => {
    vi.useFakeTimers();
    const lines = logger.$testCapture();
    const central = await start({ HUB_SERVICE_COMPONENT: 'api' });
    await vi.advanceTimersByTimeAsync(20 * MINUTE_MS);
    testMatch.same(announced(central), []);
    const warnings = lines.filter((l) => l.fields?.['missing'] !== undefined);
    assert.equal(warnings.length, 1);
    testMatch.same(warnings[0]?.fields?.['missing'], [
      'HUB_SERVICE_APPLICATION',
      'HUB_SERVICE_ENVIRONMENT',
    ]);
  });

  test('[app-t309] it is announced again within every interval, until the hub stops', async () => {
    vi.useFakeTimers();
    const central = await start({ ...SETTINGS, HUB_SERVICE_INTERVAL_MS: String(MINUTE_MS) });
    assert.equal(announced(central).length, 1);
    await vi.advanceTimersByTimeAsync(MINUTE_MS * 0.89);
    assert.equal(announced(central).length, 1);
    await vi.advanceTimersByTimeAsync(MINUTE_MS * 0.12);
    assert.equal(announced(central).length, 2);
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    const count = announced(central).length;
    assert.ok(count >= 3);
    await hub.stop();
    await vi.advanceTimersByTimeAsync(10 * MINUTE_MS);
    assert.equal(announced(central).length, count);
  });

  test('[app-t310] a hub that is down holds nothing; when it is back one announcement goes up, not one per interval missed', async () => {
    vi.useFakeTimers();
    logger.$testCapture();
    config.load({ sources: [testTool.source(SETTINGS, 'env')] });
    const central = MemoryHub.create();
    central.isDown = true;
    hub.use(central.transport());
    await hub.start();
    await vi.advanceTimersByTimeAsync(60 * MINUTE_MS);
    testMatch.same(announced(central), []);
    central.isDown = false;
    await vi.advanceTimersByTimeAsync(MINUTE_MS);
    assert.equal(announced(central).length, 1);
    await vi.advanceTimersByTimeAsync(5 * MINUTE_MS);
    assert.equal(announced(central).length, 2);
  });

  test('[app-t311] with HUB_REPORT_KEY it goes up signed, and the central side opens it', async () => {
    const central = await start({ ...SETTINGS, HUB_REPORT_KEY: 'r'.repeat(32) });
    const sent = central.sent.find((s) => s.channel === CHANNEL)?.data;
    const opened = await hubSigning.openReport(CHANNEL, sent);
    assert.equal(opened.ok, true);
    testMatch.like(opened, { data: { service: 'billing-api', environment: 'prod-eu' } });
    assert.equal((await hubSigning.openReport('errors.raised', sent)).ok, false);
  });

  test('[app-t321] a service that runs from its build names its manifest', async () => {
    const digest = `sha256:${'a'.repeat(64)}`;
    runtimeInfo.use({ manifestDigest: digest });
    const central = await start(SETTINGS);
    testMatch.same(announced(central)[0]?.manifest, { digest });
  });

  test('[app-t322] two versions that run side by side are told apart by it; one without a build names none', async () => {
    const digests: unknown[] = [];
    for (const manifestDigest of ['sha256:one', 'sha256:two', undefined]) {
      runtimeInfo.use({ manifestDigest });
      const central = await start(SETTINGS);
      digests.push(announced(central)[0]?.manifest);
      await hub.stop();
      hub.$testReset();
      hubAreas.$testReset();
      hubAreas.service();
    }
    testMatch.same(digests, [{ digest: 'sha256:one' }, { digest: 'sha256:two' }, undefined]);
  });

  test('[app-t323] it says which areas and channels of the hub are used: attached or not, on or off', async () => {
    const levels = { setLevels: () => undefined, resetLevels: () => undefined };
    hubAreas.logger(levels as unknown as LoggerLevelsTarget);
    const loggerArea = (isAttached: boolean, isOn: boolean): ServiceHubArea => ({
      area: 'logger',
      isAttached,
      channels: [
        { channel: 'logger.levels-changed', direction: 'downstream', mode: 'broadcast', isOn },
        { channel: 'logger.levels', direction: 'request', isOn },
      ],
    });
    const said: unknown[] = [];
    const on = {
      ...SETTINGS,
      HUB_LOGGER_CAN_SET_LEVELS: 'true',
      HUB_LOGGER_SHOULD_FETCH_ON_START: 'true',
      HUB_VERIFY_KEY: 'v'.repeat(32),
    };
    for (const { env, areas } of [
      { env: SETTINGS, areas: undefined },
      { env: on, areas: undefined },
      { env: on, areas: ['service'] },
    ]) {
      config.load({ sources: [testTool.source(env, 'env')] });
      const central = MemoryHub.create();
      hub.use(central.transport(), areas === undefined ? {} : { areas });
      await hub.start();
      const used = announced(central)[0]?.hub ?? [];
      said.push(used.find((a) => a.area === 'logger'));
      testMatch.same(
        used.find((a) => a.area === 'service'),
        {
          area: 'service',
          isAttached: true,
          channels: [],
        },
      );
      // An area no code registered is not there: the manifest names it, so it is not used.
      assert.equal(
        used.some((a) => a.area === 'config'),
        false,
      );
      await hub.stop();
      hub.$testReset();
    }
    testMatch.same(said, [
      loggerArea(true, false),
      loggerArea(true, true),
      loggerArea(false, false),
    ]);
  });
});
