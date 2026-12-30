<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
 ░██████  ░████████ ░████████
      ░██ ░██    ░██░██    ░██
 ░███████ ░██    ░██░██    ░██
░██   ░██ ░███   ░██░███   ░██
 ░█████░██░██░█████ ░██░█████
          ░██       ░██
          ░██       ░██

   ░██
   ░██
░████████░██    ░██░████████  ░███████  ░███████
   ░██   ░██    ░██░██    ░██░██    ░██░██
   ░██   ░██    ░██░██    ░██░█████████ ░███████
   ░██   ░██   ░███░███   ░██░██              ░██
    ░████ ░█████░██░██░█████  ░███████  ░███████
                ░██░██
          ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 types
🟩 bulk
🟩 stable

🟦 typescript

🟥 x-js-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/app-types

Types of the Leyyo application packages, shared with front ends (the leyyo `web` rule): only
interfaces and type aliases, no runtime code, no Node.js or browser API.

| Type                  | What it is                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `BulkEntry`           | one request inside a bulk request                                                                |
| `BulkResult`          | the answer to one entry                                                                          |
| `BulkRequestBody`     | body of `POST /{basic-name}/bulk`: entries by key                                                |
| `BulkResponseBody`    | its answer: results by the same keys                                                             |
| `ConfigServerValues`  | the values of a service: the answer of the config server, and `config.values-changed` on the hub |
| `ConfigDeclaration`   | the sections and fields a change may name (`config.declared`): type, limits, default             |
| `ConfigResultsReport` | how the values ended on a pod, per section (`config.results`)                                    |
| `ServiceDeclaration`  | what a running service says about itself on `service.declared` of the hub                        |
