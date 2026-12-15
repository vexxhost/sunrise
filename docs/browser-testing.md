# Browser testing

Sunrise uses Playwright for browser-level regression coverage. The default
suite starts a local Next.js development server and a minimal fake OIDC
discovery server. It does not require OpenStack credentials and cannot complete
an authenticated cloud session.

Install Chromium once on a development machine:

```bash
pnpm exec playwright install chromium
```

Run the headless suite:

```bash
pnpm test:e2e
```

Open Playwright's interactive test runner:

```bash
pnpm test:e2e:ui
```

The fake provider is intentionally limited to discovery and an authorization
landing page. Authenticated project and resource tests must use an explicitly
supplied short-lived browser storage state or a disposable test identity. Do
not commit credentials, browser storage state, or a production-only test bypass.

The local command uses the Next.js development server for a fast feedback loop.
CI builds Sunrise and runs the same suite against its standalone production
output, including the static and public assets copied into the container image.
Every test fails on uncaught page exceptions and browser `console.error` output
in addition to its workflow assertions.

## Authenticated cloud smoke tests

Real-cloud checks are opt-in and separate from the deterministic CI suite. They
reuse a short-lived identity-provider browser session to create a fresh Sunrise
session for each test. The captured file excludes Sunrise session, preference,
and application storage data, but it still contains sensitive IdP cookies: keep
it local, short-lived, and delete it when QA is complete.

Start Sunrise with the cloud configuration you want to test:

```bash
pnpm dev --hostname 127.0.0.1 --port 9990
```

In another terminal, open the headed capture flow and complete SSO manually:

```bash
pnpm test:e2e:cloud:capture -- --profile cloud --provider demo
```

The provider argument is optional; without it, enter the provider in Sunrise.
Profiles are written with user-only permissions below `playwright/.auth/`,
which is ignored by Git. Run the read-only smoke suite with:

```bash
SUNRISE_E2E_CLOUD_PROFILE=cloud pnpm test:e2e:cloud
```

The capture URL must match `SUNRISE_DASHBOARD_URL` exactly. The default is
`http://localhost:9990`; pass `--url` and `SUNRISE_E2E_CLOUD_BASE_URL` together
when the configured dashboard origin differs.

The suite starts or reuses local Sunrise automatically, verifies authenticated
deep links and live collection reads, switches project/region when alternatives
exist inside disposable test sessions, checks stale-resource recovery, and
opens Object Storage when the active provider and region expose it. It never
creates, edits, or deletes cloud resources.

The compact Instances table checks need at least one existing instance. Set
`SUNRISE_E2E_CLOUD_INSTANCE_PROJECT` to an accessible project name to select that
project in the test session. Otherwise the checks use the active project and
skip when it has no instances.

When the selected backend exposes S3 access roles, the read-only suite also
expects the captured profile to be an authorized QA identity. It verifies that
Sunrise resolves the current access role and that RGW permits both bucket and
IAM-role listing. Use a separate profile when intentionally testing a
permission-limited role; that expected-denial coverage is not part of this
positive authorization check.

Disposable mutation checks require an additional, resource-specific opt-in.
The key-pair check imports a unique public-only test key into the active project
and removes it through the Sunrise UI in a `finally` block:

```bash
SUNRISE_E2E_CLOUD_PROFILE=cloud \
SUNRISE_E2E_CLOUD_MUTATIONS=key-pairs pnpm test:e2e:cloud
```

The opt-in S3 transfer checks use a new disposable bucket for each browser
mode. They verify nested-prefix uploads, single and bulk downloads, and
multipart resume after a reload at 320 px. The checks compare the resumed
object's checksum and verify that the completed part is not sent again.
Set the project explicitly. For proxy coverage, run a Sunrise instance at
the same hostname with `SUNRISE_S3_DIRECT_BROWSER=false` and provide its
origin. The proxy check uses `unzip` to validate the downloaded archive:

```bash
SUNRISE_E2E_CLOUD_PROFILE=cloud \
SUNRISE_E2E_CLOUD_BUCKET_PROJECT=demo-project1 \
SUNRISE_E2E_CLOUD_MUTATIONS=s3-multipart \
SUNRISE_E2E_CLOUD_S3_PROXY_URL=http://localhost:9991 \
pnpm test:e2e:cloud e2e/cloud/s3-object-transfers.spec.ts
```

Without the proxy origin, only the direct case runs. The direct case uses
the base URL and requires the RGW CORS policy to allow that origin.
For multipart completion recovery in direct mode, allow the request header
`x-amz-meta-sunrise-upload-attempt` and expose the same response header on
`HEAD` (alongside the existing `ETag` requirement for multipart parts).

For S3 folder creation, both browser modes require the object gateway to
enforce [conditional `PutObject` with `If-None-Match: *`](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html#AmazonS3-PutObject-request-header-IfNoneMatch).
Preserve the header through any ingress or proxy. Direct mode must also allow
`If-None-Match` in the effective RGW CORS policy if it restricts request
headers. Before relying on the protection, verify on a disposable bucket
that a repeated create is rejected and leaves the existing bytes intact.
Test versioned buckets too if used; [Ceph RGW 21.2 checks the current version](https://github.com/ceph/ceph/blob/v21.2.0/src/rgw/driver/rados/rgw_rados.cc#L3109-L3124).
Sunrise does not retry the marker write or fall back to an unconditional PUT.

The opt-in folder-marker check creates a single disposable bucket in the
selected project. It uses Sunrise to attempt both direct and proxy folder
creation over an occupied key, first unversioned and then versioned. An
explicit AWS SDK profile seeds and checks the exact object bytes and removes
the tracked objects and their versions. Use a short-lived QA profile scoped
to the same S3 account as the selected Sunrise project:

```bash
SUNRISE_E2E_CLOUD_PROFILE=cloud \
SUNRISE_E2E_CLOUD_BUCKET_PROJECT=demo-project1 \
SUNRISE_E2E_CLOUD_MUTATIONS=s3-folder-markers \
SUNRISE_E2E_CLOUD_S3_PROXY_URL=http://localhost:9991 \
SUNRISE_E2E_CLOUD_S3_ENDPOINT=https://s3.example \
SUNRISE_E2E_CLOUD_S3_PROFILE=qa-s3 \
pnpm test:e2e:cloud e2e/cloud/s3-folder-markers.spec.ts
```

Run mutation checks only with a disposable test identity and project. An
interrupted process cannot guarantee cleanup, so confirm that no key pair whose
name starts with `sunrise-e2e-` and no bucket whose name starts with
`sunrise-e2e-multipart-` or `sunrise-e2e-folder-` remains after an interrupted
run. Never enable cloud mutations in the deterministic browser workflow.

To test an already deployed Sunrise instead of local development, capture and
run against the same origin:

```bash
pnpm test:e2e:cloud:capture -- --profile staging --url https://sunrise.example
SUNRISE_E2E_CLOUD_PROFILE=staging \
SUNRISE_E2E_CLOUD_BASE_URL=https://sunrise.example \
SUNRISE_E2E_CLOUD_START_SERVER=0 pnpm test:e2e:cloud
```

Use `SUNRISE_E2E_CLOUD_IGNORE_HTTPS_ERRORS=1` only for disposable environments
whose browser-facing certificate is intentionally untrusted. Set it for both
the capture command and the smoke suite. Recapture a profile whenever its IdP
session expires. Never add a password, token, browser state file, or production
authentication bypass to the repository or CI.

## Kubernetes rolling-update test

The local kind harness has a separate opt-in test for shared-session and
zero-downtime rollout behavior. It requires two ready Sunrise replicas, the
Redis session backend, ingress-provider cookie affinity, the chart's safe
rolling strategy, and a browser profile captured against the kind origin. Both
the Envoy Gateway and ingress-nginx kind providers use the same secure
`sunrise-affinity` cookie contract:

```bash
SUNRISE_E2E_CLOUD_IGNORE_HTTPS_ERRORS=1 \
pnpm test:e2e:cloud:capture -- \
  --profile kind \
  --provider demo \
  --url https://sunrise.localtest.me

make -C deploy/k8s/kind sunrise-rollout-test
```

The test creates a fresh Sunrise session from the captured IdP state, verifies
that session directly against every current pod, and then replaces the whole
replica set while continuously loading an authenticated collection through the
Gateway. It requires every replacement pod to accept the original session.
This changes only the Kubernetes Deployment; it does not mutate OpenStack or
Object Storage resources.

By default the test performs a same-image rolling restart. Pass a loaded or
pullable image to diagnose a real build transition:

```bash
make -C deploy/k8s/kind sunrise-rollout-test \
  E2E_TARGET_IMAGE=sunrise:kind-next
```

When the chart uses a non-default affinity cookie name, pass the same value as
`E2E_AFFINITY_COOKIE`.

Keep the Server Actions encryption key stable between images participating in
one rollout. A changed key can invalidate actions rendered by an old pod while
a new pod handles their submission.

Different Next.js builds also contain different static assets. A normal
Kubernetes Service does not route the `?dpl=` cache-busting query to the pod
whose image contains those assets. The kind ingress provider generates an
affinity cookie so one browser's page and asset requests remain on the same
ready endpoint during the rollout. The target-image mode intentionally reports
missing assets, HTTP failures, and browser-console errors instead of masking
build skew. See the
[Next.js deployment ID documentation](https://nextjs.org/docs/app/api-reference/config/next-config-js/deploymentId).
The target image remains deployed after a successful or failed rollout; pass
the previous image in another run when explicitly testing a rollback.
