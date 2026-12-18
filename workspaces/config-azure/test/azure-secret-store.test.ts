import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SecretReadError } from '@leyyo/app-config';
import { AzureSecretStore, type AzureSecretStoreOptions } from '@leyyo/app-config-azure';

describe('AzureSecretStore', () => {
  test('[app-t245] reads the latest or a pinned version of a secret with its version id (acc: no real account yet)', async () => {
    const asked: unknown[] = [];
    const getSecret = (
      name: string,
      options?: { version?: string },
    ): Promise<{ value?: string; properties: { version?: string } }> => {
      asked.push([name, options?.version]);
      if (name === 'none') {
        return Promise.resolve({ properties: {} });
      }
      const version = options?.version ?? 'v-9';
      return Promise.resolve({ value: `${name}@${version}`, properties: { version } });
    };
    const client = { getSecret } as unknown as AzureSecretStoreOptions['client'];
    const store = new AzureSecretStore({ client });
    assert.equal(store.name, 'azure-key-vault');
    testMatch.same(await store.read('db-password'), { value: 'db-password@v-9', version: 'v-9' });
    testMatch.same(await store.read('db-password/v-2'), {
      value: 'db-password@v-2',
      version: 'v-2',
    });
    assert.ok((await testTool.rejectionOf(store.read('none'))) instanceof SecretReadError);
    testMatch.same(asked, [
      ['db-password', undefined],
      ['db-password', 'v-2'],
      ['none', undefined],
    ]);
  });
});
