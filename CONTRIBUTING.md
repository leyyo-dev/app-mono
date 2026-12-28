# Contributing

Leyyo monorepo of the application-level packages: every package lives in `workspaces/{role}` and
is published as `@leyyo/app-{role}` (`workspaces/infra` is `@leyyo/app-infra`). The root
`workspaces` field lists them in build order. The developer tools (bump, commit, publish,
banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

`@leyyo/app-types` (`workspaces/types`) holds only the types shared with front ends: no runtime
code, no Node.js or browser API (`"types": []`). With no code to load it has no package guard
and does not depend on `@leyyo/core`, which is for Node.js only.

## Dependencies

- `@leyyo/core` (leyyo/common-mono) and `@leyyo/server` (leyyo/server-mono) come from the
  registry. They are peer dependencies of every package, and dev dependencies for its own tests.
- A library a package needs (`@prometheus-io/client`) is installed by that package only and re-exported from
  it.
- Inside this repository packages resolve to their source through the `@leyyo/app-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first. A package guards itself in a module its
entry point imports before any other code (`src/leyyo/guard.ts`).

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[app-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Shared helpers come from `@leyyo/core/testing` (`testTool`: config sources, `errorOf`, `codeOf`,
  `settle`, a recording hook transport, a lifecycle of its own); never copy them into a test file.
- Test runs are quiet: console output shows only for failing tests, and test workers write
  nothing to stdout (`vitest.setup.ts`).
- `npm run test:dist` runs the tests on the built packages (after `npm run build`);
  `LEYYO_TEST_MODE` is `dist` then, `source` otherwise (`vitest.shared.ts`). What a package exports
  is imported by its name, never from `../src/...`. A test of an internal module is a test of the
  sources only: it is skipped under `dist` (`test.skipIf(IS_DIST)` / `describe.skipIf(IS_DIST)`)
  and loads the module with `await import(...)` in a `beforeAll` or in the test, never with a
  static import, which would register the package's classes a second time beside the built copy
  (`FQN "…" is already used`); see `workspaces/infra/test/core-hooks.test.ts` (2026-12-23).
- Tests on real servers run only when their keys are set (`testTool.envOf`) and are skipped
  otherwise: `@leyyo/app-config-vault` on the `ly-vault` container of leyyo/docker-compose
  (`APP_VAULT_URL`, `APP_VAULT_TOKEN`: the address and its root token; app-t270 … app-t274). They
  write under a path of their own and delete what they made; the container is never stopped (a
  server that is away is a closed port). The other secret stores wait for an account.
- A suite gated on a server's keys names what it runs against with `vitestKit.useRealRun(...)` of
  `@leyyo/test`. A full run with the server keys and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`) records it in `docs/real-runs.json`; never record with a filter
  (`-t`, one file), and never write a line by hand.
- A fake of a server answers as the server does: what a real run shows (a status, a body, an
  error) goes into the fake in the same round (`KvMemory` of `@leyyo/app-config-vault`).
- A fake of a cloud service sits below the real SDK client, never in its place, so the SDK makes
  the errors an application sees (2026-12-23): an HTTP handler of the client
  (`SecretsManagerMemory` of `@leyyo/app-config-aws`, `KeyVaultMemory` of
  `@leyyo/app-config-azure`) or a gRPC server of the test (`SecretManagerMemory` of
  `@leyyo/app-config-gcp`; `@grpc/grpc-js` and `@grpc/proto-loader` are its dev dependencies for
  that). Until an account is at hand its answers come from the provider's API reference; the fake
  says so.
- A run that the machine sleeps through fails the tests in flight (a test timeout, a time limit
  met too early), whatever the environment: a recording run keeps the machine awake
  (`caffeinate -i npm test`). Seen 2026-12-23 on app-t92 and app-t165.
- `@leyyo/http-fetch` is a dev dependency of `@leyyo/app-config-vault`, for its tests on a real
  server only.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
