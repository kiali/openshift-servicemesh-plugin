import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import OverviewPage from '../OverviewPage';
import { useFleetMeshItems } from '../../hooks/useFleetMeshItems';
import type { UseFleetMeshItemsResult } from '../../hooks/useFleetMeshItems';
import type { FleetMeshItem } from '../../types/fleetMesh';
import { makeMesh, makeEnrichedCP } from '../../__fixtures__/testFactories';

rstest.mock('react-router', () => ({
  Link: ({ to, children }: { children?: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useParams: rstest.fn(() => ({}))
}));

rstest.mock('../../hooks/useFleetMeshItems', { mock: true });

const makeItem = (overrides: Partial<FleetMeshItem> = {}): FleetMeshItem => ({
  metadata: { name: 'test-mesh' },
  kind: 'managed',
  detailLink: '/fleet-mesh/meshes/managed/mesh-system/test-mesh',
  clusterCount: 1,
  statusRank: 0,
  conditions: [{ type: 'Ready', status: 'True' }],
  ...overrides
});

function mockDefaults(overrides: Partial<UseFleetMeshItemsResult> = {}): void {
  rstest.mocked(useFleetMeshItems).mockReturnValue({
    items: [],
    loaded: true,
    mcms: [],
    mcmsLoaded: true,
    mcmsError: null,
    enrichedPlanes: [],
    enrichmentLoaded: true,
    enrichmentError: null,
    searchLoaded: true,
    searchError: null,
    ...overrides
  });
}

afterEach(() => rstest.clearAllMocks());

describe('OverviewPage', () => {
  it('renders the page title', () => {
    mockDefaults();
    render(<OverviewPage />);
    expect(screen.getByText('Overview')).toBeInTheDocument();
  });

  it('shows spinners while mesh data is loading', () => {
    mockDefaults({ mcmsLoaded: false });
    render(<OverviewPage />);
    expect(screen.getByLabelText('Loading fleet meshes')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading recent issues')).toBeInTheDocument();
  });

  it('shows spinners while control plane data is loading', () => {
    mockDefaults({ searchLoaded: false });
    render(<OverviewPage />);
    expect(screen.getByLabelText('Loading control planes')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading recent issues')).toBeInTheDocument();
  });

  it('renders Meshes card when enrichment is loaded', () => {
    const items = [makeItem(), makeItem({ metadata: { name: 'mesh-2' } })];
    mockDefaults({ items, enrichmentLoaded: true });
    render(<OverviewPage />);
    expect(screen.getByText('Meshes')).toBeInTheDocument();
  });

  it('renders Meshes card before enrichment using MCM data', () => {
    const mcms = [makeMesh(), makeMesh({ metadata: { name: 'mesh-2', namespace: 'mesh-system' } })];
    mockDefaults({ mcms, enrichmentLoaded: false, items: [] });
    render(<OverviewPage />);
    expect(screen.getByText('Meshes')).toBeInTheDocument();
  });

  it('renders Meshes card while MCMs are loading', () => {
    mockDefaults({ mcmsLoaded: false });
    render(<OverviewPage />);
    expect(screen.getByText('Meshes')).toBeInTheDocument();
  });

  it.each([{ code: 403 }, new Error('Model does not exist')])(
    'keeps discovered counts visible after the MCM watch fails: %j',
    mcmsError => {
      mockDefaults({ mcmsLoaded: false, mcmsError, items: [makeItem({ kind: 'discovered' })] });
      render(<OverviewPage />);
      expect(screen.queryByLabelText('Loading fleet meshes')).not.toBeInTheDocument();
      expect(screen.getByTestId('donut-segment-Healthy')).toHaveTextContent('Healthy: 1');
    }
  );

  it('renders Control Planes card when search is loaded', () => {
    const enrichedPlanes = [
      makeEnrichedCP({ clusterName: 'cluster-a' }),
      makeEnrichedCP({ clusterName: 'cluster-b', metadata: { name: 'cp-2' } })
    ];
    mockDefaults({ enrichedPlanes });
    render(<OverviewPage />);
    expect(screen.getByText('Control Planes')).toBeInTheDocument();
  });

  it('shows donut chart for Ready meshes in card body', () => {
    const items = [makeItem({ conditions: [{ type: 'Ready', status: 'True' }] })];
    mockDefaults({ items, enrichmentLoaded: true });
    render(<OverviewPage />);
    const donuts = screen.getAllByTestId('chart-donut');
    expect(donuts.length).toBeGreaterThanOrEqual(1);
    expect(donuts[0]).toHaveAttribute('data-subtitle', 'total');
  });

  it('shows donut chart for failed meshes in card body', () => {
    const items = [makeItem({ conditions: [{ type: 'Ready', status: 'False', reason: 'ClustersNotReady' }] })];
    mockDefaults({ items, enrichmentLoaded: true });
    render(<OverviewPage />);
    const donuts = screen.getAllByTestId('chart-donut');
    expect(donuts.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('donut-segment-Failure')).toBeInTheDocument();
  });

  it('classifies mesh as Degraded when Ready=True but secondary condition is False', () => {
    const items = [
      makeItem({
        conditions: [
          { type: 'Ready', status: 'True' },
          { type: 'Reconciled', status: 'False', reason: 'ReconcileError' }
        ]
      })
    ];
    mockDefaults({ items, enrichmentLoaded: true });
    render(<OverviewPage />);
    expect(screen.getByTestId('donut-segment-Degraded')).toHaveTextContent('Degraded: 1');
  });

  it('does not classify as Degraded when secondary condition is Unknown', () => {
    const items = [
      makeItem({
        conditions: [
          { type: 'Ready', status: 'True' },
          { type: 'Progressing', status: 'Unknown' }
        ]
      })
    ];
    mockDefaults({ items, enrichmentLoaded: true });
    render(<OverviewPage />);
    expect(screen.getByTestId('donut-segment-Degraded')).toHaveTextContent('Degraded: 0');
    expect(screen.getByTestId('donut-segment-Healthy')).toHaveTextContent('Healthy: 1');
  });

  it('shows donut chart for control plane health in card body', () => {
    const enrichedPlanes = [
      makeEnrichedCP({ status: { conditions: [{ type: 'Ready', status: 'True' }] } }),
      makeEnrichedCP({
        clusterName: 'cluster-b',
        metadata: { name: 'cp-2' },
        status: { conditions: [{ type: 'Ready', status: 'False', reason: 'ReconcileError' }] }
      })
    ];
    mockDefaults({ enrichedPlanes });
    render(<OverviewPage />);
    expect(screen.getByText('Control Planes')).toBeInTheDocument();
    const donuts = screen.getAllByTestId('chart-donut');
    const cpDonut = donuts.find(d => d.getAttribute('data-subtitle') === 'total');
    expect(cpDonut).toBeTruthy();
  });

  it('shows empty state in Meshes card when no meshes exist', () => {
    mockDefaults();
    render(<OverviewPage />);
    expect(screen.getByText('No managed or discovered meshes found.')).toBeInTheDocument();
  });

  it.each([{ code: 403 }, new Error('watch failed'), new Error('Model does not exist')])(
    'does not claim managed meshes are absent after %j',
    mcmsError => {
      mockDefaults({ mcmsLoaded: false, mcmsError });
      render(<OverviewPage />);
      expect(screen.getByText('Managed meshes are unavailable. No discovered meshes found.')).toBeInTheDocument();
      expect(screen.queryByText('No managed or discovered meshes found.')).not.toBeInTheDocument();
      expect(screen.queryByTestId('chart-donut')).not.toBeInTheDocument();
    }
  );

  it('waits for discovery before showing an empty result after an MCM error', () => {
    mockDefaults({ mcmsLoaded: false, mcmsError: { code: 403 }, enrichmentLoaded: false });
    render(<OverviewPage />);
    expect(screen.getByLabelText('Loading discovered meshes')).toBeInTheDocument();
    expect(screen.queryByText('No managed or discovered meshes found.')).not.toBeInTheDocument();
    expect(screen.queryByText('Managed meshes are unavailable. No discovered meshes found.')).not.toBeInTheDocument();
  });

  it('waits for Search even when empty enrichment has loaded, then recovers from a Search error', () => {
    const unavailableManaged = { mcmsLoaded: false, mcmsError: { code: 403 }, enrichmentLoaded: true };
    mockDefaults({ ...unavailableManaged, searchLoaded: false });
    const { rerender } = render(<OverviewPage />);
    expect(screen.getByLabelText('Loading discovered meshes')).toBeInTheDocument();
    expect(screen.queryByText(/No discovered meshes found/)).not.toBeInTheDocument();
    expect(screen.queryByText('No managed or discovered meshes found.')).not.toBeInTheDocument();

    mockDefaults({ ...unavailableManaged, searchLoaded: false, searchError: new Error('Search unavailable') });
    rerender(<OverviewPage />);
    expect(screen.getByText('Discovered meshes are unavailable.')).toBeInTheDocument();
    expect(screen.getByText('Unable to load control plane data')).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading discovered meshes')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Loading control planes')).not.toBeInTheDocument();
    expect(screen.queryByText(/No discovered meshes found/)).not.toBeInTheDocument();

    mockDefaults({ ...unavailableManaged, searchLoaded: true });
    rerender(<OverviewPage />);
    expect(screen.getByText('Managed meshes are unavailable. No discovered meshes found.')).toBeInTheDocument();
    expect(screen.queryByText('Discovered meshes are unavailable.')).not.toBeInTheDocument();
  });

  it.each([
    { searchError: new Error('Search unavailable'), searchLoaded: true },
    { enrichmentError: new Error('Enrichment unavailable') }
  ])('does not report empty discovery after a discovery error: %j', failure => {
    mockDefaults({ ...failure, mcmsLoaded: false, mcmsError: { code: 403 } });
    render(<OverviewPage />);
    expect(screen.getByText('Discovered meshes are unavailable.')).toBeInTheDocument();
    expect(screen.queryByText(/No discovered meshes found/)).not.toBeInTheDocument();
    expect(screen.queryByText('No managed or discovered meshes found.')).not.toBeInTheDocument();
  });

  it('keeps managed counts visible when Search fails before its first load', () => {
    mockDefaults({ items: [makeItem()], searchLoaded: false, searchError: new Error('Search unavailable') });
    render(<OverviewPage />);
    expect(screen.getByTestId('donut-segment-Healthy')).toHaveTextContent('Healthy: 1');
    expect(screen.getByText('Unable to load control plane data. Some meshes may not be shown.')).toBeInTheDocument();
    expect(screen.queryByText('Discovered meshes are unavailable.')).not.toBeInTheDocument();
  });

  it('shows empty state in Control Planes card when no control planes exist', () => {
    mockDefaults();
    render(<OverviewPage />);
    expect(screen.getByText('No control planes discovered across the fleet.')).toBeInTheDocument();
  });

  it('shows "No issues detected" when everything is healthy', () => {
    const items = [makeItem({ conditions: [{ type: 'Ready', status: 'True' }] })];
    const mcms = [makeMesh({ status: { conditions: [{ type: 'Ready', status: 'True' }] } })];
    const enrichedPlanes = [makeEnrichedCP({ status: { conditions: [{ type: 'Ready', status: 'True' }] } })];
    mockDefaults({ items, mcms, enrichedPlanes, enrichmentLoaded: true });
    render(<OverviewPage />);
    expect(screen.getByText('No issues detected.')).toBeInTheDocument();
  });

  it('shows recent issues when meshes have non-True conditions', () => {
    const mcms = [
      makeMesh({
        status: {
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ClustersNotReady', lastTransitionTime: '2026-06-24T10:00:00Z' }
          ]
        }
      })
    ];
    mockDefaults({ mcms });
    render(<OverviewPage />);
    expect(screen.getByText('Clusters Not Ready')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'test-mesh' });
    expect(link).toHaveAttribute('href', '/fleet-mesh/meshes/managed/mesh-system/test-mesh');
  });

  it('shows control plane issues in recent issues card', () => {
    const enrichedPlanes = [
      makeEnrichedCP({
        clusterName: 'cluster-a',
        metadata: { name: 'default' },
        status: {
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ReconcileError', lastTransitionTime: '2026-06-24T11:00:00Z' }
          ]
        }
      })
    ];
    mockDefaults({ enrichedPlanes });
    render(<OverviewPage />);
    expect(screen.getByText('Reconcile Error')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'cluster-a / default' });
    expect(link).toHaveAttribute('href', '/fleet-mesh/control-planes/standalone/cluster-a/default');
  });

  it('shows per-cluster mesh issues in recent issues card', () => {
    const mcms = [
      makeMesh({
        status: {
          conditions: [{ type: 'Ready', status: 'True' }],
          clusterStatus: [
            {
              clusterName: 'cluster-a',
              conditions: [
                {
                  type: 'TrustDistributed',
                  status: 'False',
                  reason: 'ReconcileError',
                  lastTransitionTime: '2026-06-24T09:00:00Z'
                }
              ]
            }
          ]
        }
      })
    ];
    mockDefaults({ mcms });
    render(<OverviewPage />);
    expect(screen.getByText('Reconcile Error')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'test-mesh / cluster-a' });
    expect(link).toHaveAttribute('href', '/fleet-mesh/meshes/managed/mesh-system/test-mesh');
  });

  it('shows both mesh and control plane issues together sorted by time', () => {
    const mcms = [
      makeMesh({
        status: {
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ClustersNotReady', lastTransitionTime: '2026-06-24T08:00:00Z' }
          ]
        }
      })
    ];
    const enrichedPlanes = [
      makeEnrichedCP({
        clusterName: 'cluster-a',
        metadata: { name: 'default' },
        status: {
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ReconcileError', lastTransitionTime: '2026-06-24T10:00:00Z' }
          ]
        }
      })
    ];
    mockDefaults({ mcms, enrichedPlanes });
    render(<OverviewPage />);

    expect(screen.getByText('Clusters Not Ready')).toBeInTheDocument();
    expect(screen.getByText('Reconcile Error')).toBeInTheDocument();

    const meshLink = screen.getByRole('link', { name: 'test-mesh' });
    expect(meshLink).toHaveAttribute('href', '/fleet-mesh/meshes/managed/mesh-system/test-mesh');
    const cpLink = screen.getByRole('link', { name: 'cluster-a / default' });
    expect(cpLink).toHaveAttribute('href', '/fleet-mesh/control-planes/standalone/cluster-a/default');

    const rows = screen.getAllByRole('row');
    const dataRows = rows.filter(r => r.querySelector('td'));
    expect(dataRows).toHaveLength(2);
    expect(dataRows[0]).toHaveTextContent('cluster-a / default');
    expect(dataRows[1]).toHaveTextContent('test-mesh');
  });

  it('shows mesh error alert when mesh watch fails', () => {
    mockDefaults({ mcmsError: new Error('watch failed') });
    render(<OverviewPage />);
    expect(screen.getAllByText('Unable to load mesh data').length).toBeGreaterThanOrEqual(1);
  });

  it('shows an informational empty state when the OSSM-ACM addon is not installed', () => {
    mockDefaults({ mcmsError: new Error('Model does not exist') });
    render(<OverviewPage />);
    expect(
      screen.getByText(
        'OSSM-ACM addon is not installed. Install the addon controller to create and manage MultiClusterMesh resources.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Unable to load mesh data')).not.toBeInTheDocument();
  });

  it('does not warn about mesh issues when only the OSSM-ACM addon is missing', () => {
    mockDefaults({ mcmsError: new Error('Model does not exist') });
    render(<OverviewPage />);
    expect(screen.queryByText('Unable to load mesh data. Some issues may not be shown.')).not.toBeInTheDocument();
    expect(screen.getByText('No issues detected.')).toBeInTheDocument();
  });

  it('renders view-all links to list pages', () => {
    mockDefaults();
    render(<OverviewPage />);
    const viewAllLinks = screen.getAllByRole('link', { name: 'View all' });
    expect(viewAllLinks[0]).toHaveAttribute('href', '/fleet-mesh/meshes');
    expect(viewAllLinks[1]).toHaveAttribute('href', '/fleet-mesh/control-planes');
  });

  it('renders mesh section even when CP section errors', () => {
    const items = [makeItem({ conditions: [{ type: 'Ready', status: 'True' }] })];
    mockDefaults({ items, enrichmentLoaded: true, searchError: new Error('search failed') });
    render(<OverviewPage />);
    expect(screen.getByText('Meshes')).toBeInTheDocument();
    const donuts = screen.getAllByTestId('chart-donut');
    expect(donuts.find(d => d.getAttribute('data-subtitle') === 'total')).toBeTruthy();
    expect(screen.getAllByText('Unable to load control plane data').length).toBeGreaterThanOrEqual(1);
  });

  it('shows partial-data warning in issues card when only mesh data fails', () => {
    mockDefaults({ mcmsError: new Error('watch failed') });
    render(<OverviewPage />);
    expect(screen.getByText('Unable to load mesh data. Some issues may not be shown.')).toBeInTheDocument();
    expect(screen.queryByText('No issues detected.')).not.toBeInTheDocument();
  });

  it('shows partial-data warning in issues card when only CP data fails', () => {
    mockDefaults({ searchError: new Error('search failed') });
    render(<OverviewPage />);
    expect(screen.getByText('Unable to load control plane data. Some issues may not be shown.')).toBeInTheDocument();
    expect(screen.queryByText('No issues detected.')).not.toBeInTheDocument();
  });

  it('shows CP error in issues card when enrichmentError is set but searchError is null', () => {
    mockDefaults({ enrichmentError: new Error('enrichment failed') });
    render(<OverviewPage />);
    expect(screen.getByText('Unable to load control plane data. Some issues may not be shown.')).toBeInTheDocument();
    expect(screen.queryByText('No issues detected.')).not.toBeInTheDocument();
  });

  it('shows partial-data warning alongside issues from the working source', () => {
    const enrichedPlanes = [
      makeEnrichedCP({
        status: {
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ReconcileError', lastTransitionTime: '2026-06-24T10:00:00Z' }
          ]
        }
      })
    ];
    mockDefaults({ mcmsError: new Error('watch failed'), enrichedPlanes });
    render(<OverviewPage />);
    expect(screen.getByText('Unable to load mesh data. Some issues may not be shown.')).toBeInTheDocument();
    expect(screen.getByText('Reconcile Error')).toBeInTheDocument();
  });

  it('limits recent issues to 5 most recent entries', () => {
    const mcms = [
      makeMesh({
        status: {
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ClustersNotReady', lastTransitionTime: '2026-06-24T01:00:00Z' }
          ],
          clusterStatus: [
            {
              clusterName: 'c1',
              conditions: [
                {
                  type: 'TrustDistributed',
                  status: 'False',
                  reason: 'ReconcileError',
                  lastTransitionTime: '2026-06-24T02:00:00Z'
                }
              ]
            },
            {
              clusterName: 'c2',
              conditions: [
                {
                  type: 'TrustDistributed',
                  status: 'False',
                  reason: 'ReconcileError',
                  lastTransitionTime: '2026-06-24T03:00:00Z'
                }
              ]
            },
            {
              clusterName: 'c3',
              conditions: [
                {
                  type: 'TrustDistributed',
                  status: 'False',
                  reason: 'ReconcileError',
                  lastTransitionTime: '2026-06-24T04:00:00Z'
                }
              ]
            },
            {
              clusterName: 'c4',
              conditions: [
                {
                  type: 'TrustDistributed',
                  status: 'False',
                  reason: 'ReconcileError',
                  lastTransitionTime: '2026-06-24T05:00:00Z'
                }
              ]
            },
            {
              clusterName: 'c5',
              conditions: [
                {
                  type: 'TrustDistributed',
                  status: 'False',
                  reason: 'ReconcileError',
                  lastTransitionTime: '2026-06-24T06:00:00Z'
                }
              ]
            }
          ]
        }
      })
    ];
    mockDefaults({ mcms });
    render(<OverviewPage />);
    const rows = screen.getAllByRole('row');
    const dataRows = rows.filter(r => r.querySelector('td'));
    expect(dataRows).toHaveLength(5);
    expect(dataRows[0]).toHaveTextContent('c5');
    expect(dataRows[4]).toHaveTextContent('c1');
  });

  it('shows mesh loading independently from CP loading', () => {
    const items = [makeItem()];
    mockDefaults({ items, mcmsLoaded: true, enrichmentLoaded: true, searchLoaded: false });
    render(<OverviewPage />);
    expect(screen.getByText('Meshes')).toBeInTheDocument();
    expect(screen.getByLabelText('Loading control planes')).toBeInTheDocument();
  });

  it('uses mesh health from mcms when enrichmentLoaded is false', () => {
    const mcms = [
      makeMesh({ status: { conditions: [{ type: 'Ready', status: 'True' }] } }),
      makeMesh({
        metadata: { name: 'mesh-2', namespace: 'mesh-system' },
        status: { conditions: [{ type: 'Ready', status: 'False', reason: 'ClustersNotReady' }] }
      })
    ];
    mockDefaults({ mcms, enrichmentLoaded: false, items: [] });
    render(<OverviewPage />);
    const donuts = screen.getAllByTestId('chart-donut');
    const meshDonut = donuts.find(d => d.getAttribute('data-subtitle') === 'total');
    expect(meshDonut).toBeTruthy();
    expect(meshDonut).toHaveAttribute('data-title', '2');
  });
});
