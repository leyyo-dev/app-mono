# Changelog

## 2.0.46 (2026-12-28)

hub: levels with an end and call rules for some loggers (log-100, log-101)

## 2.0.45 (2026-12-28)

texts of the metrics exporter, the local event timeout and the config server's answer

## 2.0.44 (2026-12-28)

ConfigChangeOutcome names the outcome of a config change (common-2286); leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.43 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.42 (2026-12-25)

bulk, infra: the controllers state hasOwnSecurity: they decide themselves who may call them, in a bundle too

## 2.0.41 (2026-12-25)

the reason of the value form of literals (lit.2.3)

## 2.0.40 (2026-12-25)

analytics: personal and secret names are left out by default; infra and config client: health, shutdown and refresh hold on failures

## 2.0.39 (2026-12-24)

app-infra: no drain delay on a developer machine unless INFRA_DRAIN_DELAY_MS says one (app-t288)

## 2.0.38 (2026-12-23)

tests: the suite passes against the built packages (test:dist); internals read from the source only

## 2.0.37 (2026-12-17)

Probes on an optional internal port (isInternal routes)

## 2.0.36 (2026-12-16)

Metrics over OTLP next to Prometheus: otelMetrics reads the registry (app-18)

## 2.0.35 (2026-12-14)

Open the config server connection as outbound (common-1687); name the standards with @see tags (common-155); notes on the hub's start fetch and coreVersion (common-1496)

## 2.0.34 (2026-12-12)

infra: the startup probe waits for the warm-up of the routes (server-537)

## 2.0.33 (2026-12-11)

app-infra: a failing health check is warned once per outage and said again when it passes

## 2.0.32 (2026-12-07)

Report health of infra only after startup; raise core to 2.0.168

## 2.0.31 (2026-12-04)

infra: @prometheus-io/client instead of prom-client; started in @OnServe

## 2.0.30 (2026-12-04)

Leave a request that carries a traceparent to its client; infra paths without a context path
