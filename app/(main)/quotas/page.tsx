import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { OverviewRefreshButton } from '@/components/overview/OverviewRefreshButton';
import { ProjectContextHeader } from '@/components/overview/ProjectContextHeader';
import { QuotaExplorer } from '@/components/quotas/QuotaExplorer';
import { QuotaSkeleton } from '@/components/quotas/QuotaSkeleton';
import { loadCloudContext, type CloudContext } from '@/lib/cloud-context';
import { loadCurrentUserKeyPairCount } from '@/lib/openstack/nova-key-pair-count';
import { loadProjectOverview } from '@/lib/openstack/overview';

export const metadata: Metadata = {
  title: 'Quotas',
};

async function QuotaData({ cloud }: { cloud: CloudContext }) {
  const { snapshot } = cloud;
  const keyPairsAvailable = snapshot.destinations.some(
    ({ id }) => id === 'compute.key-pairs',
  );
  const scope = {
    token: cloud.keystoneToken,
    regionId: snapshot.region.id ?? undefined,
    projectId: snapshot.project.id ?? undefined,
    catalog: cloud.catalog,
  };
  const [services, keyPairCount] = await Promise.all([
    loadProjectOverview(scope),
    keyPairsAvailable ? loadCurrentUserKeyPairCount(scope) : null,
  ]);
  return (
    <>
      {keyPairsAvailable ? (
        <section aria-labelledby="current-user-heading" className="space-y-3">
          <h2 id="current-user-heading" className="text-sm font-semibold">
            Current user
          </h2>
          <dl className="max-w-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-y px-3 py-2 text-sm">
              <dt>
                <Link
                  href="/compute/key-pairs"
                  className="font-medium underline-offset-4 hover:underline"
                >
                  Key pairs
                </Link>
              </dt>
              <dd className="tabular-nums">
                {keyPairCount === null
                  ? 'Count unavailable'
                  : new Intl.NumberFormat('en').format(keyPairCount)}
              </dd>
            </div>
          </dl>
        </section>
      ) : null}
      <QuotaExplorer services={services} />
    </>
  );
}

export default async function QuotasPage() {
  const cloud = await loadCloudContext();
  const { snapshot } = cloud;

  return (
    <div className="mx-auto w-full max-w-[1600px] space-y-9 px-4 py-7 sm:px-6 lg:px-8 lg:py-9">
      <ProjectContextHeader
        title="Quotas"
        description="Review the limits and effective resource consumption reported for this project."
        context={snapshot}
        actions={<OverviewRefreshButton />}
      />

      <Suspense
        key={`${snapshot.project.id ?? 'none'}:${snapshot.region.id ?? 'none'}`}
        fallback={<QuotaSkeleton />}
      >
        <QuotaData cloud={cloud} />
      </Suspense>
    </div>
  );
}
