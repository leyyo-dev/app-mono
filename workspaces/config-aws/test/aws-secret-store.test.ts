import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, ConfigKey, Field, Secret } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { configChanges, SecretReadError, secretSources } from '@leyyo/app-config';
import {
  GetSecretValueCommand,
  type GetSecretValueCommandOutput,
} from '@aws-sdk/client-secrets-manager';
import { AwsSecretStore, type AwsSecretStoreOptions } from '@leyyo/app-config-aws';

@Config('config.test.AwsDb', { prefix: 'AWS_TEST_DB', path: 'config.test.aws-db' })
class DbConfig {
  @Field('leyyo.core.PlainText')
  @Secret()
  @ConfigKey()
  password = 'none';
}

afterEach(() => {
  secretSources.$testReset();
  configChanges.$testReset();
  config.$testReset();
});

/** A fake client: the answers by secret id, and the inputs it was sent. */
function clientOf(answers: Record<string, Partial<GetSecretValueCommandOutput>>): {
  client: AwsSecretStoreOptions['client'];
  sent: unknown[];
} {
  const sent: unknown[] = [];
  const send = (command: unknown): Promise<Partial<GetSecretValueCommandOutput>> => {
    assert.ok(command instanceof GetSecretValueCommand);
    sent.push(command.input);
    return Promise.resolve(answers[command.input.SecretId ?? ''] ?? {});
  };
  return { client: { send }, sent };
}

describe('AwsSecretStore', () => {
  test('[app-t243] reads SecretString or SecretBinary with its VersionId, and fills a secret field (acc: no real account yet)', async () => {
    const { client, sent } = clientOf({
      'prod/db': { SecretString: '{"password":"p-1"}', VersionId: 'v-1' },
      'prod/bin': { SecretBinary: new TextEncoder().encode('bytes') },
    });
    const store = new AwsSecretStore({ client, versionStage: 'AWSPENDING' });
    assert.equal(store.name, 'aws-secrets-manager');
    testMatch.same(await store.read('prod/db'), { value: '{"password":"p-1"}', version: 'v-1' });
    testMatch.same(await store.read('prod/bin'), { value: 'bytes' });
    testMatch.like(sent[0], { SecretId: 'prod/db', VersionStage: 'AWSPENDING' });
    assert.ok((await testTool.rejectionOf(store.read('prod/none'))) instanceof SecretReadError);

    config.load({ sources: [testTool.source({}, 'env')] });
    secretSources.use({
      store: new AwsSecretStore({ client, name: 'aws-eu' }),
      secrets: { 'config.test.aws-db': { password: 'prod/db#password' } },
    });
    await configChanges.loadRemote();
    assert.equal(config.get(DbConfig).password, 'p-1');
    assert.equal(Object.hasOwn(sent.at(-1) as object, 'VersionStage'), false);
  });
});
