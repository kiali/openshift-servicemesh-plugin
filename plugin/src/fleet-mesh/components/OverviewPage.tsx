import { useMemo } from 'react';
import type { FC } from 'react';
import { Link } from 'react-router';
import { Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import {
  Alert,
  Card,
  CardBody,
  CardTitle,
  EmptyState,
  EmptyStateBody,
  Grid,
  GridItem,
  Label,
  PageSection,
  Spinner,
  Title,
  Tooltip
} from '@patternfly/react-core';
import { TopologyIcon, ServerIcon } from '@patternfly/react-icons';
import { useFleetMeshItems } from '../hooks/useFleetMeshItems';
import type { MultiClusterMesh } from '../types/multiClusterMesh';
import type { K8sCondition } from '../types/common';
import type { EnrichedControlPlane } from '../types/istio';
import type { StatusColor } from '../utils/statusUtils';
import { deriveStatus, translateStatusLabel } from '../utils/statusUtils';
import { StatusDonutChart } from './StatusDonutChart';
import type { StatusCounts } from './StatusDonutChart';
import { cpTypeSegment } from '../utils/cpTypeSegment';
import { useKialiTranslation } from 'utils/I18nUtils';
import { isOssmAcmAddonMissing } from '../../openshift/utils/watchErrors';
import { HelpHint } from './HelpHint';

function countByStatus<T>(
  items: T[],
  getConditions: (item: T) => K8sCondition[] | undefined,
  conditionType?: string
): StatusCounts {
  const counts = { degraded: 0, notReady: 0, ready: 0, unknown: 0 };
  for (const item of items) {
    const { color } = deriveStatus(getConditions(item), conditionType);
    if (color === 'green') counts.ready++;
    else if (color === 'orange') counts.degraded++;
    else if (color === 'grey') counts.unknown++;
    else counts.notReady++;
  }
  return counts;
}

type IssueKind = 'mesh' | 'controlPlane';

interface RecentIssue {
  color: StatusColor;
  kind: IssueKind;
  label: string;
  lastTransitionTime?: string;
  link: string;
  source: string;
}

const MAX_ISSUES = 5;
const TOP_K_THRESHOLD = 100;

function insertTopK(buffer: RecentIssue[], issue: RecentIssue, k: number): void {
  if (buffer.length < k) {
    buffer.push(issue);
    return;
  }
  let oldestIdx = 0;
  let oldestTime = buffer[0].lastTransitionTime ?? '';
  for (let i = 1; i < buffer.length; i++) {
    const t = buffer[i].lastTransitionTime ?? '';
    if (t < oldestTime) {
      oldestTime = t;
      oldestIdx = i;
    }
  }
  if ((issue.lastTransitionTime ?? '') > oldestTime) buffer[oldestIdx] = issue;
}

const sortByNewest = (a: RecentIssue, b: RecentIssue): number => {
  if (!a.lastTransitionTime) return 1;
  if (!b.lastTransitionTime) return -1;
  return b.lastTransitionTime.localeCompare(a.lastTransitionTime);
};

function collectRecentIssues(meshes: MultiClusterMesh[], controlPlanes: EnrichedControlPlane[]): RecentIssue[] {
  const issues: RecentIssue[] = [];
  let useTopK = false;

  const addIssue = (issue: RecentIssue): void => {
    if (useTopK) {
      insertTopK(issues, issue, MAX_ISSUES);
    } else {
      issues.push(issue);
      if (issues.length >= TOP_K_THRESHOLD) {
        useTopK = true;
        issues.sort(sortByNewest);
        issues.length = MAX_ISSUES;
      }
    }
  };

  for (const mesh of meshes) {
    const meshName = mesh.metadata?.name ?? '';
    const meshNamespace = mesh.metadata?.namespace ?? '';
    const meshLink = `/fleet-mesh/meshes/managed/${encodeURIComponent(meshNamespace)}/${encodeURIComponent(meshName)}`;

    for (const c of mesh.status?.conditions ?? []) {
      if (c.status === 'True') continue;
      const { label, color } = deriveStatus([c], c.type);
      addIssue({
        kind: 'mesh',
        source: meshName,
        link: meshLink,
        label,
        color,
        lastTransitionTime: c.lastTransitionTime
      });
    }

    for (const cs of mesh.status?.clusterStatus ?? []) {
      for (const c of cs.conditions ?? []) {
        if (c.status === 'True') continue;
        const { label, color } = deriveStatus([c], c.type);
        addIssue({
          kind: 'mesh',
          source: `${meshName} / ${cs.clusterName}`,
          link: meshLink,
          label,
          color,
          lastTransitionTime: c.lastTransitionTime
        });
      }
    }
  }

  for (const cp of controlPlanes) {
    for (const c of cp.status?.conditions ?? []) {
      if (c.status === 'True') continue;
      const { label, color } = deriveStatus([c], c.type);
      addIssue({
        kind: 'controlPlane',
        source: `${cp.clusterName} / ${cp.metadata.name}`,
        link: `/fleet-mesh/control-planes/${cpTypeSegment(cp)}/${encodeURIComponent(cp.clusterName)}/${encodeURIComponent(cp.metadata.name)}`,
        label,
        color,
        lastTransitionTime: c.lastTransitionTime
      });
    }
  }

  issues.sort(sortByNewest);
  return issues.slice(0, MAX_ISSUES);
}

const OverviewPage: FC = () => {
  const { t } = useKialiTranslation();
  const {
    items,
    mcms,
    mcmsLoaded,
    mcmsError,
    enrichedPlanes,
    enrichmentLoaded,
    enrichmentError,
    searchLoaded,
    searchError
  } = useFleetMeshItems();

  const ossmAcmAddonMissing = isOssmAcmAddonMissing(mcmsLoaded, mcmsError);
  const meshLoadError = !!mcmsError && !ossmAcmAddonMissing;
  const managedLoaded = mcmsLoaded || !!mcmsError;

  // Two-phase Meshes: show MCM counts immediately, add discovered when ready
  const meshCount = enrichmentLoaded ? items.length : mcms.length;
  const meshStatusCounts = useMemo(
    () => (enrichmentLoaded ? countByStatus(items, i => i.conditions) : countByStatus(mcms, m => m.status?.conditions)),
    [items, mcms, enrichmentLoaded]
  );

  const cpLoaded = searchLoaded || !!searchError;
  const cpSectionError = searchError ?? enrichmentError;
  const cpCount = enrichedPlanes.length;

  const cpStatusCounts = useMemo(() => countByStatus(enrichedPlanes, cp => cp.status?.conditions), [enrichedPlanes]);

  const recentIssues = useMemo(() => collectRecentIssues(mcms, enrichedPlanes), [mcms, enrichedPlanes]);

  return (
    <>
      <PageSection>
        <Title headingLevel="h1">{t('Overview')}</Title>
      </PageSection>

      <PageSection>
        <Grid hasGutter>
          <GridItem span={5}>
            <Grid hasGutter>
              <GridItem span={12}>
                <Card>
                  <CardTitle style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>
                      <TopologyIcon style={{ marginRight: '0.5rem' }} />
                      <Tooltip
                        content={t(
                          'A mesh is a set of clusters whose Istio control planes share a mesh ID and work together. Managed meshes are stitched together via a MultiClusterMesh resource on the hub; discovered meshes are observed in the fleet without a MultiClusterMesh CR involved in managing them.'
                        )}
                      >
                        <span>
                          {t('Meshes')} <HelpHint />
                        </span>
                      </Tooltip>
                    </span>
                    <Link to="/fleet-mesh/meshes" style={{ fontSize: 'var(--pf-v6-global--FontSize--sm)' }}>
                      {t('View all')}
                    </Link>
                  </CardTitle>
                  <CardBody style={{ overflow: 'hidden' }}>
                    {!managedLoaded ? (
                      <Spinner size="md" aria-label={t('Loading fleet meshes')} />
                    ) : (
                      <>
                        {(ossmAcmAddonMissing || meshLoadError) && (
                          <Alert
                            variant="warning"
                            isInline
                            isPlain
                            title={
                              ossmAcmAddonMissing
                                ? t(
                                    'OSSM-ACM addon is not installed. Install the addon controller to create and manage MultiClusterMesh resources.'
                                  )
                                : t('Unable to load mesh data')
                            }
                            style={{ marginBottom: '0.5rem' }}
                          />
                        )}
                        {!!cpSectionError && (
                          <Alert
                            variant="warning"
                            isInline
                            isPlain
                            title={t('Unable to load control plane data. Some meshes may not be shown.')}
                            style={{ marginBottom: '0.5rem' }}
                          />
                        )}
                        {meshCount === 0 ? (
                          cpSectionError ? (
                            <EmptyState variant="xs">
                              <EmptyStateBody>{t('Discovered meshes are unavailable.')}</EmptyStateBody>
                            </EmptyState>
                          ) : !searchLoaded || !enrichmentLoaded ? (
                            <Spinner size="md" aria-label={t('Loading discovered meshes')} />
                          ) : (
                            <EmptyState variant="xs">
                              <EmptyStateBody>
                                {mcmsError
                                  ? t('Managed meshes are unavailable. No discovered meshes found.')
                                  : t('No managed or discovered meshes found.')}
                              </EmptyStateBody>
                            </EmptyState>
                          )
                        ) : (
                          <StatusDonutChart counts={meshStatusCounts} subtitle={t('total')} />
                        )}
                      </>
                    )}
                  </CardBody>
                </Card>
              </GridItem>

              <GridItem span={12}>
                <Card>
                  <CardTitle style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>
                      <ServerIcon style={{ marginRight: '0.5rem' }} />
                      <Tooltip
                        content={t(
                          'A control plane manages the proxies on one cluster of a mesh, providing them with routing configuration and certificates through the istiod service.'
                        )}
                      >
                        <span>
                          {t('Control Planes')} <HelpHint />
                        </span>
                      </Tooltip>
                    </span>
                    <Link to="/fleet-mesh/control-planes" style={{ fontSize: 'var(--pf-v6-global--FontSize--sm)' }}>
                      {t('View all')}
                    </Link>
                  </CardTitle>
                  <CardBody style={{ overflow: 'hidden' }}>
                    {!cpLoaded ? (
                      <Spinner size="md" aria-label={t('Loading control planes')} />
                    ) : cpSectionError ? (
                      <Alert variant="danger" isInline isPlain title={t('Unable to load control plane data')} />
                    ) : cpCount === 0 ? (
                      <EmptyState variant="xs">
                        <EmptyStateBody>{t('No control planes discovered across the fleet.')}</EmptyStateBody>
                      </EmptyState>
                    ) : (
                      <StatusDonutChart counts={cpStatusCounts} subtitle={t('total')} />
                    )}
                  </CardBody>
                </Card>
              </GridItem>
            </Grid>
          </GridItem>

          <GridItem span={7}>
            <Card isCompact style={{ height: '100%' }}>
              <CardTitle>{t('Recent Issues')}</CardTitle>
              <CardBody>
                {!managedLoaded || !cpLoaded ? (
                  <Spinner size="md" aria-label={t('Loading recent issues')} />
                ) : meshLoadError && cpSectionError ? (
                  <Alert variant="danger" isInline isPlain title={t('Unable to load fleet data')} />
                ) : (
                  <>
                    {(meshLoadError || cpSectionError) && (
                      <Alert
                        variant="warning"
                        isInline
                        isPlain
                        title={
                          meshLoadError
                            ? t('Unable to load mesh data. Some issues may not be shown.')
                            : t('Unable to load control plane data. Some issues may not be shown.')
                        }
                        style={{ marginBottom: '1rem' }}
                      />
                    )}
                    {recentIssues.length === 0 && !meshLoadError && !cpSectionError ? (
                      <EmptyState variant="xs">
                        <EmptyStateBody>{t('No issues detected.')}</EmptyStateBody>
                      </EmptyState>
                    ) : recentIssues.length > 0 ? (
                      <table className="pf-v6-c-table pf-m-grid-md pf-m-compact" role="grid">
                        <thead className="pf-v6-c-table__thead">
                          <tr className="pf-v6-c-table__tr">
                            <th className="pf-v6-c-table__th" scope="col">
                              <Tooltip
                                content={t('The mesh or control plane reporting the issue. Links to its detail page.')}
                              >
                                <span>
                                  {t('Source')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col">
                              <Tooltip content={t('The issue status, derived from the reported condition.')}>
                                <span>
                                  {t('Status')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col">
                              <Tooltip content={t('When the condition last changed status.')}>
                                <span>
                                  {t('Last Transition')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="pf-v6-c-table__tbody">
                          {recentIssues.map(issue => (
                            <tr className="pf-v6-c-table__tr" key={`${issue.kind}-${issue.source}-${issue.label}`}>
                              <td className="pf-v6-c-table__td">
                                <Tooltip content={issue.kind === 'mesh' ? t('Mesh') : t('Control Plane')}>
                                  {issue.kind === 'mesh' ? (
                                    <TopologyIcon style={{ marginRight: '0.5rem' }} />
                                  ) : (
                                    <ServerIcon style={{ marginRight: '0.5rem' }} />
                                  )}
                                </Tooltip>
                                <Link to={issue.link}>{issue.source}</Link>
                              </td>
                              <td className="pf-v6-c-table__td">
                                <Label color={issue.color} isCompact>
                                  {translateStatusLabel(issue.label, t)}
                                </Label>
                              </td>
                              <td className="pf-v6-c-table__td">
                                {issue.lastTransitionTime ? <Timestamp timestamp={issue.lastTransitionTime} /> : '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                  </>
                )}
              </CardBody>
            </Card>
          </GridItem>
        </Grid>
      </PageSection>
    </>
  );
};

export default OverviewPage;
