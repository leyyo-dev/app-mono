/**
 * prom-client, for what `metrics` does not offer (its types, a summary, ...). Only this package
 * installs it; services import it from here and never add it to their own package.json.
 */
export * as prometheus from 'prom-client';
