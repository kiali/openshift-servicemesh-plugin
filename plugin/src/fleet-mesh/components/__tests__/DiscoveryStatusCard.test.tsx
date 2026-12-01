import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DiscoveryStatusCard } from '../DiscoveryStatusCard';
import type { ClusterMeshStatus } from '../../types/multiClusterMesh';
import type { K8sCondition } from '../../types/common';
rstest.mock('react-router', () => ({
  Link: ({ to, children }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useParams: rstest.fn(() => ({}))
}));

// ---------------------------------------------------------------------------
// Test data factories
// ---------------------------------------------------------------------------

const makeCondition = (
  type: string,
  status: 'True' | 'False' | 'Unknown',
  reason?: string,
  message?: string
): K8sCondition => ({ type, status, reason, message });

const makeCluster = (
  name: string,
  discovery?: { message?: string; reason?: string; status: 'True' | 'False' | 'Unknown' }
): ClusterMeshStatus => ({
  clusterName: name,
  conditions: discovery
    ? [makeCondition('DiscoveryDistributed', discovery.status, discovery.reason, discovery.message)]
    : []
});

// ---------------------------------------------------------------------------
// Row rendering
// ---------------------------------------------------------------------------

describe('DiscoveryStatusCard — row status labels', () => {
  it('shows the friendly label for DiscoveryDistributed=True', () => {
    render(<DiscoveryStatusCard clusterStatuses={[makeCluster('cluster-a', { status: 'True' })]} />);
    expect(screen.getByText('cluster-a')).toBeInTheDocument();
    expect(screen.getByText('Distributed')).toBeInTheDocument();
  });

  it.each([
    ['TokenPending', 'Token Pending'],
    ['DistributionPending', 'Distribution Pending']
  ])('shows the friendly pending label when DiscoveryDistributed is False with %s', (reason, label) => {
    render(<DiscoveryStatusCard clusterStatuses={[makeCluster('cluster-a', { status: 'False', reason })]} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('shows the friendly label for a cluster with no API endpoint', () => {
    render(
      <DiscoveryStatusCard clusterStatuses={[makeCluster('cluster-a', { status: 'False', reason: 'NoAPIEndpoint' })]} />
    );
    expect(screen.getByText('No API Endpoint')).toBeInTheDocument();
  });

  it('shows the raw reason when DiscoveryDistributed is False with an unknown reason', () => {
    render(
      <DiscoveryStatusCard clusterStatuses={[makeCluster('cluster-a', { status: 'False', reason: 'WeirdReason' })]} />
    );
    expect(screen.getByText('WeirdReason')).toBeInTheDocument();
  });

  it('shows Unknown when the cluster has no DiscoveryDistributed condition', () => {
    render(
      <DiscoveryStatusCard
        clusterStatuses={[
          makeCluster('cluster-a'),
          makeCluster('cluster-b', { status: 'True', reason: 'Distributed' })
        ]}
      />
    );
    expect(screen.getByText('Unknown')).toBeInTheDocument();
  });

  it('shows the condition message in the Details column and a dash when absent', () => {
    render(
      <DiscoveryStatusCard
        clusterStatuses={[
          makeCluster('cluster-a', {
            status: 'False',
            reason: 'NoAPIEndpoint',
            message: 'Cluster has no API endpoint'
          }),
          makeCluster('cluster-b', { status: 'True' })
        ]}
      />
    );
    expect(screen.getByText('Cluster has no API endpoint')).toBeInTheDocument();
    expect(screen.getAllByText('-').length).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// Filter toggles
// ---------------------------------------------------------------------------

describe('DiscoveryStatusCard — filters', () => {
  const clusters = [
    makeCluster('dist-cluster', { status: 'True' }),
    makeCluster('token-pending-cluster', { status: 'False', reason: 'TokenPending' }),
    makeCluster('no-endpoint-cluster', { status: 'False', reason: 'NoAPIEndpoint' })
  ];

  it('filters to only Distributed clusters', async () => {
    const user = userEvent.setup();
    render(<DiscoveryStatusCard clusterStatuses={clusters} />);
    await user.click(screen.getByText('Distributed (1)'));
    expect(screen.getByText('dist-cluster')).toBeInTheDocument();
    expect(screen.queryByText('token-pending-cluster')).not.toBeInTheDocument();
    expect(screen.queryByText('no-endpoint-cluster')).not.toBeInTheDocument();
  });

  it('filters to only Pending clusters', async () => {
    const user = userEvent.setup();
    render(<DiscoveryStatusCard clusterStatuses={clusters} />);
    await user.click(screen.getByText('Pending (1)'));
    expect(screen.getByText('token-pending-cluster')).toBeInTheDocument();
    expect(screen.queryByText('dist-cluster')).not.toBeInTheDocument();
    expect(screen.queryByText('no-endpoint-cluster')).not.toBeInTheDocument();
  });

  it('filters to only Failed clusters', async () => {
    const user = userEvent.setup();
    render(<DiscoveryStatusCard clusterStatuses={clusters} />);
    await user.click(screen.getByText('Failed (1)'));
    expect(screen.getByText('no-endpoint-cluster')).toBeInTheDocument();
    expect(screen.queryByText('dist-cluster')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Empty states
// ---------------------------------------------------------------------------

describe('DiscoveryStatusCard — empty states', () => {
  it('shows no-clusters message when clusterStatuses is empty', () => {
    render(<DiscoveryStatusCard clusterStatuses={[]} />);
    expect(screen.getByText('No clusters are part of this mesh yet.')).toBeInTheDocument();
  });

  it('shows not-reported message when no cluster carries a DiscoveryDistributed condition', () => {
    render(<DiscoveryStatusCard clusterStatuses={[makeCluster('cluster-a'), makeCluster('cluster-b')]} />);
    expect(screen.getByText('Discovery status is not reported for this mesh.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Cluster links
// ---------------------------------------------------------------------------

describe('DiscoveryStatusCard — cluster links', () => {
  it('links cluster names to ACM cluster detail pages', () => {
    render(<DiscoveryStatusCard clusterStatuses={[makeCluster('cluster-a', { status: 'True' })]} />);
    expect(screen.getByRole('link', { name: 'cluster-a' })).toHaveAttribute(
      'href',
      '/multicloud/infrastructure/clusters/details/cluster-a/cluster-a/overview'
    );
  });
});
