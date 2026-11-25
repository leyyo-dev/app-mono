// The entry of `node --import @leyyo/app-otel/register`: the loader hook of ES modules and the
// instrumentations of the libraries, before the application loads them. The traces start when
// the application imports `@leyyo/app-otel` and its lifecycle starts.
import { register } from 'import-in-the-middle/register-hooks.mjs';
import { otelInstrumentations } from './instrumentations.ts';

// In the application's thread (`module.registerHooks`), which Node.js 24 runs.
register();
otelInstrumentations.register();
