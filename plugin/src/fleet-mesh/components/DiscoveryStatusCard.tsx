import { useMemo } from 'react';
import type { FC, ReactNode } from 'react';
import { Link } from 'react-router';
import { Card, CardBody, CardTitle, EmptyState, EmptyStateBody } from '@patternfly/react-core';
import type { ClusterMeshStatus } from '../types/multiClusterMesh';
import type { K8sCondition } from '../types/common';
import { clusterDetailLink } from '../utils/linkUtils';
import { transientReasons } from '../utils/statusUtils';
import { MeshStatus } from './MeshStatus';
import { VirtualFilterTable } from './VirtualFilterTable';
import type { CategoryLabel, VirtualFilterColumn } from './VirtualFilterTable';
import { useKialiTranslation } from 'utils/I18nUtils';
import { clusterMeshStatusRowKey, clusterMeshStatusSearchMatch } from '../utils/tableCallbacks';

function findCondition(conditions: ClusterMeshStatus['conditions'], type: string): K8sCondition | undefined {
  return conditions?.find(c => c.type === type);
}

type DiscoveryCategory = 'ready' | 'pending' | 'failed';

function categorizeDiscovery(cs: ClusterMeshStatus): DiscoveryCategory {
  const discovery = findCondition(cs.conditions, 'DiscoveryDistributed');
  if (!discovery || discovery.status === 'Unknown') return 'pending';
  if (discovery.status === 'True') return 'ready';
  return discovery.reason !== undefined && transientReasons.has(discovery.reason) ? 'pending' : 'failed';
}

interface DiscoveryStatusCardProps {
  clusterStatuses: ClusterMeshStatus[];
}

function discoveryStatusHeaderTooltip(t: (key: string) => string): ReactNode {
  return (
    <div>
      <div>
        {t(
          'Whether the mesh has shared its cross-cluster endpoint discovery configuration with this cluster, so its services can reach, and be reached from, the other clusters in the mesh.'
        )}
      </div>
      <div style={{ marginTop: '0.5rem' }}>
        <div>
          <strong>{t('Distributed')}:</strong>{' '}
          {t('the add-on controller delivered the discovery configuration to this cluster.')}
        </div>
        <div>
          <strong>{t('Pending')}:</strong> {t('delivery is in progress, or the outcome is not reported yet.')}
        </div>
        <div>
          <strong>{t('Failed')}:</strong>{' '}
          {t('delivery did not complete; cross-cluster service discovery will not work on this cluster until it does.')}
        </div>
      </div>
    </div>
  );
}

/**
 * Card displaying per-cluster endpoint discovery status from the
 * DiscoveryDistributed condition on the MultiClusterMesh status. Unlike trust
 * distribution, discovery has no certificate-style timestamps, so the
 * condition is the card's only data source and no watches are needed.
 */
export const DiscoveryStatusCard: FC<DiscoveryStatusCardProps> = ({ clusterStatuses }) => {
  const { t } = useKialiTranslation();

  // Labels are translated here (in addition to VirtualFilterTable's t()) so the
  // i18n extractor sees the keys; the second t() is a no-op on translated text.
  const categoryLabels = useMemo<CategoryLabel[]>(
    () => [
      { key: 'all', label: t('All ({{count}})') },
      { key: 'ready', label: t('Distributed ({{count}})') },
      { key: 'pending', label: t('Pending ({{count}})') },
      { key: 'failed', label: t('Failed ({{count}})') }
    ],
    [t]
  );

  const columns = useMemo<VirtualFilterColumn<ClusterMeshStatus>[]>(
    () => [
      {
        key: 'cluster',
        headerTooltip: t('The selected cluster to which this discovery status applies.'),
        label: t('Cluster'),
        render: cs => <Link to={clusterDetailLink(cs.clusterName)}>{cs.clusterName}</Link>,
        width: '25%'
      },
      {
        key: 'discoveryStatus',
        headerTooltip: discoveryStatusHeaderTooltip(t),
        label: t('Discovery Status'),
        render: cs => <MeshStatus conditions={cs.conditions} conditionType="DiscoveryDistributed" isCompact />,
        width: '25%'
      },
      {
        key: 'details',
        headerTooltip: t('The message reported with the per-cluster discovery condition.'),
        label: t('Details'),
        render: cs => findCondition(cs.conditions, 'DiscoveryDistributed')?.message ?? '-',
        width: '50%'
      }
    ],
    [t]
  );

  if (clusterStatuses.length === 0) {
    return (
      <Card isCompact>
        <CardTitle>
          <strong>{t('Discovery Status')}</strong>
        </CardTitle>
        <CardBody>
          <EmptyState variant="xs">
            <EmptyStateBody>{t('No clusters are part of this mesh yet.')}</EmptyStateBody>
          </EmptyState>
        </CardBody>
      </Card>
    );
  }

  // An add-on that predates endpoint discovery reporting writes no
  // DiscoveryDistributed conditions; showing every cluster as Unknown would
  // misread that as a fleet-wide discovery problem.
  if (!clusterStatuses.some(cs => findCondition(cs.conditions, 'DiscoveryDistributed'))) {
    return (
      <Card isCompact>
        <CardTitle>
          <strong>{t('Discovery Status')}</strong>
        </CardTitle>
        <CardBody>
          <EmptyState variant="xs">
            <EmptyStateBody>{t('Discovery status is not reported for this mesh.')}</EmptyStateBody>
          </EmptyState>
        </CardBody>
      </Card>
    );
  }

  return (
    <Card isCompact>
      <CardTitle>
        <strong>{t('Discovery Status ({{count}})', { count: clusterStatuses.length })}</strong>
      </CardTitle>
      <CardBody>
        <VirtualFilterTable
          categorize={categorizeDiscovery}
          categoryLabels={categoryLabels}
          columns={columns}
          emptyMessage="No clusters match the current filter."
          items={clusterStatuses}
          rowKey={clusterMeshStatusRowKey}
          searchMatch={clusterMeshStatusSearchMatch}
          searchPlaceholder="Filter by cluster name"
        />
      </CardBody>
    </Card>
  );
};
