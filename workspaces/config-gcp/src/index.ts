import './leyyo/guard.ts';
export { GoogleSecretStore, type GoogleSecretStoreOptions } from './google-secret-store.ts';
// The SDK comes with this package, so the process holds one copy of it.
export { SecretManagerServiceClient } from '@google-cloud/secret-manager';
