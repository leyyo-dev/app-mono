import './leyyo/guard.ts';
export { AzureSecretStore, type AzureSecretStoreOptions } from './azure-secret-store.ts';
// The SDK comes with this package, so the process holds one copy of it.
export { SecretClient } from '@azure/keyvault-secrets';
