// The entry point imports this module before any other code of the package, so a second copy
// fails here, before it touches the shared registries. @leyyo/core comes first: it loads the
// Symbol.metadata polyfill the decorators of the package need. The URL finds the package's
// assets (the default favicon.ico).
import { packageGuard } from '@leyyo/core';

packageGuard.register('@leyyo/app-web', import.meta.url);
