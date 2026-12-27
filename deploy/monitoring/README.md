# Sunrise Operator Monitoring

These are opt-in [Prometheus alerting rules](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)
for the metrics Sunrise already exports. Nothing is installed by the Sunrise
Helm chart, and no Prometheus Operator CRDs are required.

## Set Up Scraping

1. Follow the [chart metrics instructions](../k8s/chart/README.md#metrics) to
   enable `/metrics`. Mount the matching token from a Secret as a file readable
   by Prometheus. Do not copy the token into scrape config, command arguments,
   or alert labels.
2. Use the job in [prometheus.example.yml](prometheus.example.yml) as a starting
   point. Set the Service name, namespace, address family, and Secret path for
   your deployment. Grant Prometheus read-only discovery access to EndpointSlices,
   Services, and Pods in the target namespace. Use a private network path and
   restrict access to the scraper; use verified TLS if traffic leaves that trust
   boundary. See [Prometheus Kubernetes discovery](https://prometheus.io/docs/prometheus/latest/configuration/configuration/#kubernetes_sd_config).
3. Check `up{job="sunrise"}` and `sunrise_build_info{job="sunrise"}` in
   Prometheus before enabling the [rules](sunrise-alerts.yml). Keep one scrape
   target per replica because the counters are per process; scraping a
   load-balanced Service address as one target mixes counters across replicas.
   Do not filter out unready Pods if you want Redis readiness alerts.
4. Load the rules in Prometheus or in your deployment's existing rule manager.
   The examples scope one Sunrise deployment to `job="sunrise"`. For multiple
   deployments sharing a Prometheus server, use distinct job names and match
   each job independently in the corresponding rules. Do not merge unrelated
   deployments into one ratio. Route `severity: warning` through your existing
   Alertmanager policy after observing normal traffic against the defaults.

## Triage Alerts

| Alert | First check |
| --- | --- |
| `SunriseMetricsTargetMissing` | No target for five minutes. Check discovery permissions, Service selectors, and whether the job is loaded. Silence during an intentional shutdown. |
| `SunriseMetricsScrapeFailed` | A discovered replica cannot be scraped. Check the scrape error in Targets; `401` points to the bearer token, `404` to the route or disabled metrics. This is not a user-facing availability probe. |
| `SunriseOpenStackFailuresHigh` | Check the named service, its catalog endpoint, and the `openstack.request` and `openstack.mutation` logs. Expected 4xx responses are not counted as failures. |
| `SunriseAuthRefreshFailuresHigh` | Check the failing target (`keystone` or `rgw`) and the authentication logs. Expiry and reauthentication outcomes are not counted as infrastructure errors. |
| `SunriseRedisReadinessFailed` | Check the replica's readiness logs, Redis connectivity, and whether its credential can perform the required writes. The alert requires observed failures, so a cookie-backed or unprobed process does not alert. |
| `SunriseRgwFailuresHigh` | Check the named RGW API, endpoint connectivity, and server-side SDK logs. The rule counts no-status and 5xx errors, not normal S3 denials. Browser-direct requests are not represented. |

The rate alerts start at more than 10% failures and at least 20 attempts in
10 minutes, sustained for five minutes. These are starter thresholds, not
SLOs. No alert in a quiet project or an unused service proves nothing about
availability. Do not add project IDs, request IDs, or other tenant data to
scrape labels. Use scoped logs for request-level diagnosis.

For latency triage, graph the successful OpenStack request p95 by service:

```promql
histogram_quantile(0.95, sum by (service_type, le) (
  rate(sunrise_openstack_request_duration_seconds_bucket{job="sunrise",outcome="success"}[10m])
))
```

## Validate Changes

From this directory, use `promtool` from your Prometheus distribution:

```sh
promtool check config --syntax-only prometheus.example.yml
promtool test rules sunrise-alerts.test.yml
```

CI runs the same commands with the pinned Prometheus LTS image. The test data
is synthetic; it does not check network connectivity, configuration in a live
cluster, or Alertmanager routes.
