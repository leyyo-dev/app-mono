import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, hub, logger, systemInfo, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { hubAreas, type ErrorReportRules } from '@leyyo/app-hub';

/** Stands in for `errorReports` of `@leyyo/error`: it records what the area feeds it. */
const fed: { rules: ErrorReportRules | undefined; actor: string; reason?: string }[] = [];

hubAreas.errorReports({
  setRules: (rules, change) => {
    fed.push({ rules, ...change });
  },
});

afterEach(async () => {
  await hub.stop();
  fed.length = 0;
  hubAreas.$testReset();
  hub.$testReset();
  await testResets.$testRun();
});

describe('the error reports area of the hub', () => {
  test('[app-t216] it takes the rules at start, then the changes for this service, newer ones only, audited before they apply', async () => {
    config.load({ sources: [testTool.source({ HUB_ERROR_REPORTS_CAN_SET_RULES: 'true' })] });
    const central = MemoryHub.create();
    central.answer('error-reports.rules', () => ({
      version: 3,
      include: ['velo.invoice.*'],
      exclude: [],
    }));
    hub.use(central.transport());
    const lines = logger.$testCapture();
    await hub.start();
    assert.equal(central.consumed.get('error-reports.rules-changed'), 'broadcast');
    assert.ok(central.asked.some((a) => a.channel === 'error-reports.rules'));
    testMatch.same(fed, [{ rules: { include: ['velo.invoice.*'], exclude: [] }, actor: 'hub' }]);
    // Older, for another service, a wrong shape: skipped.
    await central.publish('error-reports.rules-changed', { version: 2, include: ['*'] });
    await central.publish('error-reports.rules-changed', {
      version: 4,
      service: 'other',
      include: ['*'],
    });
    await central.publish('error-reports.rules-changed', { version: 5, include: ['not valid!'] });
    await central.publish('error-reports.rules-changed', { version: 5, include: 'velo.*' });
    await central.publish('error-reports.rules-changed', {
      version: 5,
      include: Array.from({ length: 1001 }, () => 'a'),
    });
    assert.equal(fed.length, 1);
    await central.publish('error-reports.rules-changed', {
      version: 6,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      include: ['*'],
      exclude: ['velo.auth.*'],
      reason: 'incident 42',
    });
    testMatch.like(fed[1], {
      rules: { include: ['*'], exclude: ['velo.auth.*'] },
      actor: 'hub',
      reason: 'incident 42',
    });
    // Without lists: back to the rules of the configuration.
    await central.publish('error-reports.rules-changed', { version: 7 });
    testMatch.same(fed[2], { rules: undefined, actor: 'hub' });
    const audit = lines.filter(
      (l) =>
        l.logger === 'leyyo.audit.hub' && l.message === 'error report rules change from the hub',
    );
    assert.equal(audit.length, 3);
    testMatch.like(audit[1]?.fields, { version: 6, include: ['*'], exclude: ['velo.auth.*'] });
  });

  test('[app-t217] off by default: the channel is not listened to and the rules are not asked', async () => {
    config.load({ sources: [testTool.source({})] });
    const central = MemoryHub.create();
    hub.use(central.transport());
    await hub.start();
    assert.equal(central.consumed.has('error-reports.rules-changed'), false);
    assert.equal(
      central.asked.some((a) => a.channel === 'error-reports.rules'),
      false,
    );
    assert.equal(fed.length, 0);
  });
});
