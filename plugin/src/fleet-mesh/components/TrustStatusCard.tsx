import { useMemo } from 'react';
import type { FC, ReactNode } from 'react';
import { Link } from 'react-router';
import { Trans } from 'react-i18next';
import { useK8sWatchResource, Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import { Card, CardBody, CardTitle, EmptyState, EmptyStateBody, Spinner, Title } from '@patternfly/react-core';
import type { ClusterMeshStatus } from '../types/multiClusterMesh';
import type { Certificate } from '../types/certManager';
import type { K8sCondition } from '../types/common';
import { certificateGroupVersionKind } from '../types/certManager';
import { clusterDetailLink } from '../utils/linkUtils';
import { formatGoDuration } from '../utils/goDuration';
import { transientReasons } from '../utils/statusUtils';
import { MeshStatus } from './MeshStatus';
import { VirtualFilterTable } from './VirtualFilterTable';
import type { CategoryLabel, VirtualFilterColumn } from './VirtualFilterTable';
import { useKialiTranslation } from 'utils/I18nUtils';
import { clusterMeshStatusRowKey, clusterMeshStatusSearchMatch } from '../utils/tableCallbacks';

const CLUSTER_NAME_LABEL = 'mesh.open-cluster-management.io/cluster-name';
const MESH_NAME_LABEL = 'mesh.open-cluster-management.io/mesh-name';

function findCondition(conditions: ClusterMeshStatus['conditions'], type: string): K8sCondition | undefined {
  return conditions?.find(c => c.type === type);
}

type TrustCategory = 'ready' | 'pending' | 'failed';

function categorizeTrust(cs: ClusterMeshStatus): TrustCategory {
  const trust = findCondition(cs.conditions, 'TrustDistributed');
  if (!trust || trust.status === 'Unknown') return 'pending';
  if (trust.status === 'True') return 'ready';
  return trust.reason !== undefined && transientReasons.has(trust.reason) ? 'pending' : 'failed';
}

interface TrustStatusCardProps {
  clusterStatuses: ClusterMeshStatus[];
  issuerName: string;
  meshName: string;
  meshNamespace: string;
}

function trustStatusHeaderTooltip(t: (key: string) => string): ReactNode {
  return (
    <div>
      <div>
        {t(
          'Whether the mesh root CA, signed by the cert-manager issuer configured for the mesh, has been distributed to this cluster, so its workloads can exchange trusted mTLS traffic with workloads on the other clusters in the mesh.'
        )}
      </div>
      <div style={{ marginTop: '0.5rem' }}>
        <div>
          <strong>{t('Distributed')}:</strong>{' '}
          {t('the add-on controller delivered the root CA certificate to this cluster.')}
        </div>
        <div>
          <strong>{t('Pending')}:</strong> {t('distribution is in progress, or the outcome is not reported yet.')}
        </div>
        <div>
          <strong>{t('Failed')}:</strong>{' '}
          {t(
            'distribution did not complete; workloads on this cluster cannot be trusted by the other clusters until it does.'
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Card displaying per-cluster trust status. The primary status source is the
 * per-cluster TrustDistributed condition on the MultiClusterMesh status; the
 * cert-manager Certificate watch supplies the expiry and renewal timestamps
 * and the configured duration and renewal window, which the condition does
 * not carry.
 */
export const TrustStatusCard: FC<TrustStatusCardProps> = ({ clusterStatuses, issuerName, meshName, meshNamespace }) => {
  const { t } = useKialiTranslation();
  const hasIssuer = !!issuerName;

  const [certs, certsLoaded, certsError] = useK8sWatchResource<Certificate[]>(
    hasIssuer
      ? {
          groupVersionKind: certificateGroupVersionKind,
          isList: true,
          namespace: meshNamespace,
          selector: {
            matchLabels: { [MESH_NAME_LABEL]: meshName }
          }
        }
      : null
  );

  const certsByCluster = useMemo(() => {
    const map = new Map<string, Certificate>();
    for (const cert of certs ?? []) {
      const clusterName = cert.metadata?.labels?.[CLUSTER_NAME_LABEL];
      if (clusterName) map.set(clusterName, cert);
    }
    return map;
  }, [certs]);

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
        headerTooltip: t('The selected cluster to which this trust status applies.'),
        label: t('Cluster'),
        render: cs => <Link to={clusterDetailLink(cs.clusterName)}>{cs.clusterName}</Link>,
        width: '20%'
      },
      {
        key: 'trustStatus',
        headerTooltip: trustStatusHeaderTooltip(t),
        label: t('Trust Status'),
        render: cs => <MeshStatus conditions={cs.conditions} conditionType="TrustDistributed" isCompact />,
        width: '20%'
      },
      {
        key: 'expires',
        headerTooltip: t('When the per-cluster CA certificate expires.'),
        label: t('Expires'),
        render: cs => {
          const cert = certsByCluster.get(cs.clusterName);
          return cert?.status?.notAfter ? <Timestamp timestamp={cert.status.notAfter} /> : '-';
        },
        width: '15%'
      },
      {
        key: 'renews',
        headerTooltip: t('When cert-manager will renew the per-cluster CA certificate.'),
        label: t('Renews'),
        render: cs => {
          const cert = certsByCluster.get(cs.clusterName);
          return cert?.status?.renewalTime ? <Timestamp timestamp={cert.status.renewalTime} /> : '-';
        },
        width: '15%'
      },
      {
        key: 'duration',
        headerTooltip: t('The configured validity period of the per-cluster CA certificate.'),
        label: t('Duration'),
        render: cs => {
          const cert = certsByCluster.get(cs.clusterName);
          return (cert?.spec?.duration && formatGoDuration(cert.spec.duration)) || '-';
        },
        width: '15%'
      },
      {
        key: 'renewBefore',
        headerTooltip: t('How long before expiry cert-manager renews the per-cluster CA certificate.'),
        label: t('Renew Before'),
        render: cs => {
          const cert = certsByCluster.get(cs.clusterName);
          return (cert?.spec?.renewBefore && formatGoDuration(cert.spec.renewBefore)) || '-';
        },
        width: '15%'
      }
    ],
    [certsByCluster, t]
  );

  if (!hasIssuer) {
    return (
      <Card isCompact>
        <CardTitle>
          <strong>{t('Trust Status')}</strong>
        </CardTitle>
        <CardBody>
          <EmptyState variant="xs">
            <EmptyStateBody>
              <Trans
                t={t}
                i18nKey="Trust is not configured for this mesh. Set <code>spec.security.trust.certManager.issuerRef</code> on the MultiClusterMesh to enable CA trust distribution."
                components={{ code: <code /> }}
                shouldUnescape
              />
            </EmptyStateBody>
          </EmptyState>
        </CardBody>
      </Card>
    );
  }

  if (certsError) {
    return (
      <Card isCompact>
        <CardTitle>
          <strong>{t('Trust Status')}</strong>
        </CardTitle>
        <CardBody>
          <EmptyState variant="xs">
            <Title headingLevel="h4" size="md">
              {t('Unable to load certificate data')}
            </Title>
            <EmptyStateBody>{t('An unexpected error occurred.')}</EmptyStateBody>
          </EmptyState>
        </CardBody>
      </Card>
    );
  }

  if (!certsLoaded) {
    return (
      <Card isCompact>
        <CardTitle>
          <strong>{t('Trust Status')}</strong>
        </CardTitle>
        <CardBody>
          <Spinner aria-label={t('Loading trust status')} size="lg" />
        </CardBody>
      </Card>
    );
  }

  if (clusterStatuses.length === 0) {
    return (
      <Card isCompact>
        <CardTitle>
          <strong>{t('Trust Status')}</strong>
        </CardTitle>
        <CardBody>
          <EmptyState variant="xs">
            <EmptyStateBody>{t('No clusters are part of this mesh yet.')}</EmptyStateBody>
          </EmptyState>
        </CardBody>
      </Card>
    );
  }

  return (
    <Card isCompact>
      <CardTitle>
        <strong>{t('Trust Status ({{count}})', { count: clusterStatuses.length })}</strong>
      </CardTitle>
      <CardBody>
        <VirtualFilterTable
          categorize={categorizeTrust}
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
