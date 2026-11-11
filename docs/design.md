# Design

## 1. Settings and config server (todo [4])

Proposed on 2026-11-12, after the decision of 2026-11-06 that the settings server is the config
server: one remote source for config (`@Config`) and settings (`@Settings`). Nothing of it is
built yet; section 1.6 lists what is still to decide.

### 1.1 Parts

| Part        | Where                                                                             | Does                                                                    |
| ----------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Client      | `@leyyo/app-config` (this repository)                                             | loads the values at start, applies pushed changes, publishes the schema |
| Hub channel | `@leyyo/app-hub` (config area, `hubAreas.config(configChanges, settingsChanges)`) | carries the changes to the pods and the schema to the server            |
| Server      | an application, not a library (1.6)                                               | keeps the values per service and environment, the history, the rollback |

### 1.2 At start

1. The values a pod starts with come in this order, a later layer winning over an earlier one:
   defaults in code < environment variables < config files < the mounted settings file (`k8s.8`)
   < the server < changes while running.
2. The client is a `RemoteValuesSource` given to `configChanges.useRemote(...)` and
   `settingsChanges.useRemote(...)`, loaded at the bootstrap stage: one HTTP call through
   `@leyyo/http`, `GET /services/{basic-name}/values?environment=...`, answered as values by
   section and key (`{ "leyyo.entity.WorkerSettings": { "batchSize": 200 } }`).
3. When the server cannot be reached, the pod starts with the layers below it: the mounted
   ConfigMap is the last copy the deploy wrote. The start is logged once as `config server down`
   and the client tries again in the background (the `connections` of `@leyyo/core`, an optional
   connection); once it answers, its values are applied like a change while running.
4. After the start the client sends the schema of the service (`configChanges.schema()`,
   `settingsChanges.schema()`): every section and field, whether it is sealed, secret or open
   (someone listens). The server offers only the open fields for change and shows the others
   read only.

### 1.3 Changes while running

1. The server sends a change on the hub channel of the config area, with the service, the
   environment, a version (rising per service) and who made it (`actor`, `reason`).
2. Every pod of the service applies it with `configChanges.apply(...)` /
   `settingsChanges.apply(...)` (sealed and secret keys dropped, the section checked as a whole,
   listeners run, a failing one rolls the section back); a version not newer than the last
   applied one is skipped.
3. Each pod answers its results (`applied`, `unchanged`, `refused`, `rolled-back`) on the channel;
   the server shows them per pod. A refused or rolled-back change on any pod is shown, never
   retried by itself.
4. A pod that missed a change (down, started later) gets the current values at its next start
   (1.2); the hub's resync gives it the newest version while running.

### 1.4 Secrets

The server never stores secrets. Secret fields keep coming from the environment and the mounted
secrets; they change only by a rotation (`isRotation: true` of `apply`), sent by the vault side,
never typed into the server.

### 1.5 The server

- Keeps the values per service and environment, every change with its version, actor, reason and
  time, and the results of each pod.
- Rollback is a new change back to the values of an older version, never an edit of history.
- Shows the schema the services published, so only open fields can be changed, with their types
  and rules.
- Writes the values a deploy needs into the ConfigMap's `settings.json` (`k8s.8`) on request, so
  the mounted copy of 1.2.3 stays close to the server.

### 1.6 Open

- Where the server lives: a reference application in leyyo/playbook-mono, or an application of
  impala-rd (like the text server, which moved to impala-rd on 2026-11-10).
- How a service and the server prove who they are to each other (tokens between services).
- Whether the order of 1.2.1 is right, in particular the server above the mounted file.
- Whether a refused change on some pods should be rolled back on the others.
