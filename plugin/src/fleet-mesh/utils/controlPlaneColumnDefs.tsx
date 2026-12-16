import type { TableColumn } from '@openshift-console/dynamic-plugin-sdk';
import type { EnrichedControlPlane } from '../types/istio';
import { getStatusRank } from './statusUtils';
import { sortWithComparator } from './tableCallbacks';
import { headerWithTooltip } from './columnTooltips';

const compareCpMeshID = (a: EnrichedControlPlane, b: EnrichedControlPlane): number =>
  (a.meshID ?? '').localeCompare(b.meshID ?? '');
const compareCpStatusRank = (a: EnrichedControlPlane, b: EnrichedControlPlane): number =>
  getStatusRank(a.status?.conditions) - getStatusRank(b.status?.conditions);
const cpTypeRank = (cp: EnrichedControlPlane): number => (cp.managedBy ? 0 : cp.meshID ? 1 : 2);
const compareCpType = (a: EnrichedControlPlane, b: EnrichedControlPlane): number => cpTypeRank(a) - cpTypeRank(b);

export function buildControlPlaneTableColumns(t: (key: string) => string): TableColumn<EnrichedControlPlane>[] {
  return [
    {
      ...headerWithTooltip(
        t('Name'),
        t('The name of the Istio custom resource for this control plane. Links to the control plane detail page.')
      ),
      id: 'name',
      sort: 'metadata.name'
    },
    {
      ...headerWithTooltip(
        t('Type'),
        t(
          'Managed: created for a MultiClusterMesh. Discovered: part of an unmanaged multi-cluster mesh. Standalone: not associated with a mesh.'
        )
      ),
      id: 'type',
      sort: (data: EnrichedControlPlane[], dir: string) => sortWithComparator(data, dir, compareCpType)
    },
    {
      ...headerWithTooltip(
        t('Mesh ID'),
        t('The identity shared by the control planes of a mesh, when this control plane belongs to one.')
      ),
      id: 'meshID',
      sort: (data: EnrichedControlPlane[], dir: string) => sortWithComparator(data, dir, compareCpMeshID)
    },
    {
      ...headerWithTooltip(
        t('Cluster'),
        t('The managed cluster where this control plane runs. Links to the ACM cluster detail page.')
      ),
      id: 'cluster',
      sort: 'clusterName'
    },
    {
      ...headerWithTooltip(t('Namespace'), t('The namespace where the control plane runs on its cluster.')),
      additional: true,
      id: 'namespace',
      sort: 'controlPlaneNamespace'
    },
    {
      ...headerWithTooltip(t('Version'), t('The Istio version this control plane runs.')),
      additional: true,
      id: 'version',
      sort: 'version'
    },
    {
      ...headerWithTooltip(
        t('Observe'),
        t('A link to observe this control plane in Kiali or OSSMC, when observability is available.')
      ),
      additional: true,
      id: 'observe'
    },
    {
      ...headerWithTooltip(t('Created'), t('When the Istio custom resource was created.')),
      additional: true,
      id: 'created',
      sort: 'metadata.creationTimestamp'
    },
    {
      ...headerWithTooltip(
        t('Status'),
        t('The Ready condition of the Istio custom resource, as reported by the operator.')
      ),
      id: 'status',
      sort: (data: EnrichedControlPlane[], dir: string) => sortWithComparator(data, dir, compareCpStatusRank)
    }
  ];
}

export const controlPlaneTableColumnOrder = [
  'name',
  'type',
  'meshID',
  'cluster',
  'namespace',
  'version',
  'observe',
  'created',
  'status'
] as const;

export const controlPlaneCardColumnOrder = ['name', 'cluster', 'namespace', 'version', 'observe', 'status'] as const;
