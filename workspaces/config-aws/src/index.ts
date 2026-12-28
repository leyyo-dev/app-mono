import './leyyo/guard.ts';
export { AwsSecretStore, type AwsSecretStoreOptions } from './aws-secret-store.ts';
// The SDK comes with this package, so the process holds one copy of it.
export { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
