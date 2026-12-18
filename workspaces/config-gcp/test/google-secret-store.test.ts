import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SecretReadError } from '@leyyo/app-config';
import { GoogleSecretStore, type GoogleSecretStoreOptions } from '@leyyo/app-config-gcp';

/** A fake client: the payloads by version name, and the names it was asked. */
function clientOf(payloads: Record<string, Uint8Array | string | null>): {
  client: GoogleSecretStoreOptions['client'];
  asked: string[];
} {
  const asked: string[] = [];
  const accessSecretVersion = (request: { name: string }): Promise<unknown[]> => {
    asked.push(request.name);
    const data = payloads[request.name];
    const name = request.name.replace(/latest$/, '7');
    return Promise.resolve([{ name, payload: data === undefined ? null : { data } }]);
  };
  return {
    client: { accessSecretVersion } as unknown as GoogleSecretStoreOptions['client'],
    asked,
  };
}

describe('GoogleSecretStore', () => {
  test('[app-t244] reads the latest version by id or a pinned one by name, with its version name (acc: no real account yet)', async () => {
    const { client, asked } = clientOf({
      'projects/shop/secrets/db/versions/latest': new TextEncoder().encode('p-1'),
      'projects/other/secrets/key/versions/latest': 'k-1',
      'projects/other/secrets/key/versions/3': 'k-3',
    });
    const store = new GoogleSecretStore({ client, project: 'shop' });
    assert.equal(store.name, 'gcp-secret-manager');
    testMatch.same(await store.read('db'), {
      value: 'p-1',
      version: 'projects/shop/secrets/db/versions/7',
    });
    testMatch.same(await store.read('projects/other/secrets/key'), {
      value: 'k-1',
      version: 'projects/other/secrets/key/versions/7',
    });
    testMatch.like(await store.read('projects/other/secrets/key/versions/3'), { value: 'k-3' });
    assert.ok((await testTool.rejectionOf(store.read('none'))) instanceof SecretReadError);
    testMatch.same(asked, [
      'projects/shop/secrets/db/versions/latest',
      'projects/other/secrets/key/versions/latest',
      'projects/other/secrets/key/versions/3',
      'projects/shop/secrets/none/versions/latest',
    ]);
  });
});
