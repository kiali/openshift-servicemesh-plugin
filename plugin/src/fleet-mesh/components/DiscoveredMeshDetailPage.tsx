import { useCallback, useMemo, useState } from 'react';
import type { FC } from 'react';
import { useParams, Link } from 'react-router';
import { Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import {
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  CardBody,
  CardTitle,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  EmptyState,
  EmptyStateBody,
  Flex,
  FlexItem,
  Grid,
  GridItem,
  Label,
  PageSection,
  Spinner,
  Title,
  Tooltip
} from '@patternfly/react-core';
import { useMultiClusterMeshes } from '../hooks/useMultiClusterMeshes';
import { useDiscoveredControlPlanes } from '../hooks/useDiscoveredControlPlanes';
import { useEnrichedControlPlanes } from '../hooks/useEnrichedControlPlanes';
import { useManagedClusterMap } from '../hooks/useManagedClusterMap';
import { useDiscoveredKialis } from '../hooks/useDiscoveredKialis';
import { buildKialiLinkMap, toControlPlaneLinkTargets } from '../utils/kialiLinkUtils';
import { isObservabilityDataReady } from '../utils/observabilityReady';
import type { EnrichedControlPlane } from '../types/istio';
import type { K8sCondition } from '../types/common';
import type { ClusterAvailability } from '../types/managedCluster';
import { getClusterAvailability, availabilityColor, translateAvailabilityLabel } from '../types/managedCluster';
import { oldestTimestamp } from '../utils/oldestTimestamp';
import { worstConditions } from '../utils/worstConditions';
import { clusterDetailLink } from '../utils/linkUtils';
import { ControlPlanesCard } from './ControlPlanesCard';
import { MeshStatus } from './MeshStatus';
import { statusIcon } from '../utils/statusIcon';
import { VirtualFilterTable } from './VirtualFilterTable';
import type { CategoryLabel, VirtualFilterColumn } from './VirtualFilterTable';
import { useVirtualRows } from '../hooks/useVirtualRows';
import { useKialiTranslation } from 'utils/I18nUtils';
import { HelpHint } from './HelpHint';

const CONDITION_COL_WIDTHS = ['12%', '12%', '14%', '10%', '12%', '25%', '15%'];
const CONDITION_COL_KEYS = [
  'cluster',
  'controlPlane',
  'type',
  'status',
  'reason',
  'message',
  'lastTransition'
] as const;

const discoveredClusterRowKey = (name: string): string => name;
const discoveredClusterSearchMatch = (name: string, query: string): boolean =>
  name.toLowerCase().includes(query.toLowerCase());

function uniqueNetworks(planes: EnrichedControlPlane[]): string[] {
  const networks = new Set<string>();
  for (const cp of planes) {
    if (cp.network) networks.add(cp.network);
  }
  return [...networks].sort();
}

const DiscoveredMeshDetailContent: FC<{ meshID: string }> = ({ meshID }) => {
  const { t } = useKialiTranslation();
  const [showAllConditions, setShowAllConditions] = useState(false);
  const [mcms] = useMultiClusterMeshes();
  const [managedClusterMap, managedClustersLoaded] = useManagedClusterMap();
  const { results: searchResults, loaded: searchLoaded, error: searchError } = useDiscoveredControlPlanes();
  const [enrichedPlanes, , enrichmentLoaded, enrichmentError] = useEnrichedControlPlanes(searchResults, mcms ?? []);

  const matchingPlanes = useMemo(
    () => enrichedPlanes.filter(cp => !cp.managedBy && cp.meshID === meshID),
    [enrichedPlanes, meshID]
  );

  const uniqueClusterNames = useMemo(() => {
    const names = new Set<string>();
    for (const cp of matchingPlanes) names.add(cp.clusterName);
    return [...names].sort();
  }, [matchingPlanes]);

  const clusterAvailabilityMap = useMemo(() => {
    const map = new Map<string, ClusterAvailability>();
    for (const name of uniqueClusterNames) {
      map.set(name, getClusterAvailability(managedClusterMap.get(name)));
    }
    return map;
  }, [uniqueClusterNames, managedClusterMap]);

  const discoveredClusterCategorize = useCallback(
    (name: string) => clusterAvailabilityMap.get(name) ?? 'unreachable',
    [clusterAvailabilityMap]
  );

  // Labels are translated here so the i18n extractor sees the keys;
  // VirtualFilterTable replaces the {{count}} placeholder itself.
  const discoveredClusterCategories = useMemo<CategoryLabel[]>(
    () => [
      { key: 'all', label: t('All ({{count}})') },
      { key: 'available', label: t('Available ({{count}})') },
      { key: 'unavailable', label: t('Unavailable ({{count}})') },
      { key: 'unreachable', label: t('Unreachable ({{count}})') }
    ],
    [t]
  );

  const clusterColumns = useMemo<VirtualFilterColumn<string>[]>(
    () => [
      {
        key: 'cluster',
        headerTooltip: t(
          'A cluster where a control plane of this mesh was observed. Links to the ACM cluster detail page.'
        ),
        label: 'Cluster',
        render: clusterName => <Link to={clusterDetailLink(clusterName)}>{clusterName}</Link>,
        width: '60%'
      },
      {
        key: 'clusterStatus',
        headerTooltip: t('The availability of the managed cluster, as reported by ACM.'),
        label: 'Cluster Status',
        render: clusterName => {
          const availability = clusterAvailabilityMap.get(clusterName) ?? 'unreachable';
          return (
            <Label color={availabilityColor(availability)} isCompact>
              {translateAvailabilityLabel(availability, t)}
            </Label>
          );
        },
        width: '40%'
      }
    ],
    [clusterAvailabilityMap, t]
  );

  const kialiScopeFilter = useMemo(
    () =>
      matchingPlanes
        .filter(cp => cp.controlPlaneNamespace)
        .map(cp => ({ cluster: cp.clusterName, namespace: cp.controlPlaneNamespace! })),
    [matchingPlanes]
  );
  const {
    kialis,
    loaded: discoveredKialisLoaded,
    ossmcs
  } = useDiscoveredKialis(kialiScopeFilter.length > 0 ? kialiScopeFilter : undefined);
  const observabilityReady = isObservabilityDataReady(managedClustersLoaded, discoveredKialisLoaded);
  const kialiLinkMap = useMemo(
    () =>
      observabilityReady
        ? buildKialiLinkMap(kialis, ossmcs, managedClusterMap, toControlPlaneLinkTargets(matchingPlanes))
        : new Map(),
    [kialis, managedClusterMap, matchingPlanes, observabilityReady, ossmcs]
  );

  const worstConds = useMemo(() => worstConditions(matchingPlanes).conditions, [matchingPlanes]);
  const networks = useMemo(() => uniqueNetworks(matchingPlanes), [matchingPlanes]);
  const created = useMemo(() => oldestTimestamp(matchingPlanes), [matchingPlanes]);

  const hasConflict = useMemo(
    () => enrichedPlanes.some(cp => cp.managedBy && cp.meshID === meshID),
    [enrichedPlanes, meshID]
  );

  const visibleConditions = useMemo(() => {
    const all: { clusterName: string; condition: K8sCondition; cpName: string }[] = [];
    for (const cp of matchingPlanes) {
      for (const c of cp.status?.conditions ?? []) {
        all.push({ clusterName: cp.clusterName, cpName: cp.metadata.name, condition: c });
      }
    }
    return showAllConditions ? all : all.filter(entry => entry.condition.status !== 'True');
  }, [matchingPlanes, showAllConditions]);

  const {
    visibleItems: visibleConditionRows,
    topSpacer: condTopSpacer,
    bottomSpacer: condBottomSpacer,
    containerRef: condContainerRef
  } = useVirtualRows(visibleConditions);

  const loaded = searchLoaded && enrichmentLoaded;

  if (!loaded) {
    return (
      <PageSection>
        <Spinner aria-label={t('Loading mesh details')} />
      </PageSection>
    );
  }

  if (searchError) {
    return (
      <PageSection>
        <EmptyState>
          <Title headingLevel="h2" size="lg">
            {t('Error loading mesh')}
          </Title>
          <EmptyStateBody>{t('An unexpected error occurred.')}</EmptyStateBody>
        </EmptyState>
      </PageSection>
    );
  }

  if (matchingPlanes.length === 0) {
    return (
      <PageSection>
        <EmptyState>
          <Title headingLevel="h2" size="lg">
            {t('Mesh not found')}
          </Title>
          <EmptyStateBody>{t('Discovered mesh "{{meshID}}" was not found.', { meshID })}</EmptyStateBody>
        </EmptyState>
      </PageSection>
    );
  }

  const networkDisplay =
    networks.length === 0 ? (
      '-'
    ) : networks.length <= 2 ? (
      networks.join(', ')
    ) : (
      <Tooltip content={networks.join(', ')}>
        <span>
          {t('Multiple networks')} <HelpHint />
        </span>
      </Tooltip>
    );

  return (
    <>
      <PageSection>
        <Breadcrumb>
          <BreadcrumbItem>
            <Link to="/fleet-mesh/meshes">{t('Meshes')}</Link>
          </BreadcrumbItem>
          <BreadcrumbItem>{t('Discovered')}</BreadcrumbItem>
          <BreadcrumbItem isActive>{meshID}</BreadcrumbItem>
        </Breadcrumb>
        <Flex alignItems={{ default: 'alignItemsCenter' }} style={{ marginTop: '1rem' }}>
          <FlexItem>
            <Title headingLevel="h1">{meshID}</Title>
          </FlexItem>
          <FlexItem>
            <MeshStatus conditions={worstConds} conditionType="Ready" />
          </FlexItem>
        </Flex>
      </PageSection>

      <PageSection>
        <Grid hasGutter>
          {!!enrichmentError && (
            <GridItem span={12}>
              <Alert
                variant="warning"
                isInline
                title={t('Unable to load control plane data. Some information may be incomplete.')}
              />
            </GridItem>
          )}

          {hasConflict && (
            <GridItem span={12}>
              <Alert variant="warning" isInline title={t('Mesh ID Conflict')}>
                {t(
                  'This mesh ID is also used by a managed mesh. This is a misconfiguration — each mesh ID should belong to exactly one mesh.'
                )}
              </Alert>
            </GridItem>
          )}

          <GridItem span={12}>
            <Card isCompact>
              <CardBody>
                <DescriptionList isCompact columnModifier={{ default: '2Col' }}>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip content={t('The identity shared by the observed Istio control planes in this mesh.')}>
                        <span>
                          <strong>{t('Mesh ID')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>{meshID}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip
                        content={t(
                          'The Istio network identities of the clusters hosting the observed control planes, used for split-horizon DNS.'
                        )}
                      >
                        <span>
                          <strong>{t('Networks')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>{networkDisplay}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip
                        content={t('The number of distinct clusters where control planes of this mesh were observed.')}
                      >
                        <span>
                          <strong>{t('Clusters')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>{uniqueClusterNames.length}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip content={t('The oldest creation time among the control planes observed in this mesh.')}>
                        <span>
                          <strong>{t('Created')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>
                      {created ? <Timestamp timestamp={created} /> : '-'}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                </DescriptionList>
              </CardBody>
            </Card>
          </GridItem>

          <GridItem span={12}>
            <Card isCompact>
              <CardTitle>
                <strong>{t('Clusters ({{count}})', { count: uniqueClusterNames.length })}</strong>
              </CardTitle>
              <CardBody>
                <VirtualFilterTable
                  categorize={discoveredClusterCategorize}
                  categoryLabels={discoveredClusterCategories}
                  columns={clusterColumns}
                  emptyMessage="No clusters match the current filter."
                  items={uniqueClusterNames}
                  rowKey={discoveredClusterRowKey}
                  searchMatch={discoveredClusterSearchMatch}
                  searchPlaceholder="Filter by cluster name"
                />
              </CardBody>
            </Card>
          </GridItem>

          <GridItem span={12}>
            <ControlPlanesCard kialiLinks={kialiLinkMap} planes={matchingPlanes} />
          </GridItem>

          {matchingPlanes.some(cp => cp.status?.conditions?.length) && (
            <GridItem span={12}>
              <Card isCompact>
                <CardTitle>
                  <Flex
                    justifyContent={{ default: 'justifyContentSpaceBetween' }}
                    alignItems={{ default: 'alignItemsCenter' }}
                  >
                    <FlexItem>
                      <strong>{t('Conditions')}</strong>
                    </FlexItem>
                    <FlexItem>
                      <Button variant="link" onClick={() => setShowAllConditions(v => !v)}>
                        {showAllConditions ? t('Show issues only') : t('Show all conditions')}
                      </Button>
                    </FlexItem>
                  </Flex>
                </CardTitle>
                <CardBody>
                  {visibleConditions.length === 0 ? (
                    <EmptyState variant="xs">
                      <EmptyStateBody>{t('No issues detected.')}</EmptyStateBody>
                    </EmptyState>
                  ) : (
                    <>
                      <table
                        className="pf-v6-c-table pf-m-grid-md pf-m-compact"
                        role="grid"
                        style={{ tableLayout: 'fixed' }}
                      >
                        <thead className="pf-v6-c-table__thead">
                          <tr className="pf-v6-c-table__tr">
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[0] }}>
                              <Tooltip content={t('The cluster reporting this condition.')}>
                                <span>
                                  {t('Cluster')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[1] }}>
                              <Tooltip content={t('The control plane reporting this condition.')}>
                                <span>
                                  {t('Control Plane')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[2] }}>
                              <Tooltip content={t('The type of condition reported by the control plane.')}>
                                <span>
                                  {t('Type')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[3] }}>
                              <Tooltip content={t('The condition status: True, False, or Unknown.')}>
                                <span>
                                  {t('Status')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[4] }}>
                              <Tooltip content={t('A machine-readable reason code for the condition.')}>
                                <span>
                                  {t('Reason')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[5] }}>
                              <Tooltip content={t('A human-readable message explaining the condition.')}>
                                <span>
                                  {t('Message')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                            <th className="pf-v6-c-table__th" scope="col" style={{ width: CONDITION_COL_WIDTHS[6] }}>
                              <Tooltip content={t('When the condition last changed status.')}>
                                <span>
                                  {t('Last Transition')} <HelpHint />
                                </span>
                              </Tooltip>
                            </th>
                          </tr>
                        </thead>
                      </table>
                      <div ref={condContainerRef} style={{ maxHeight: '368px', overflowY: 'auto' }}>
                        <table
                          className="pf-v6-c-table pf-m-grid-md pf-m-compact"
                          role="grid"
                          style={{ tableLayout: 'fixed' }}
                        >
                          <colgroup>
                            {CONDITION_COL_KEYS.map((colKey, i) => (
                              <col key={`cond-col-${colKey}`} style={{ width: CONDITION_COL_WIDTHS[i] }} />
                            ))}
                          </colgroup>
                          <tbody className="pf-v6-c-table__tbody">
                            {condTopSpacer > 0 && (
                              <tr>
                                <td colSpan={7} style={{ height: condTopSpacer, padding: 0, border: 'none' }} />
                              </tr>
                            )}
                            {visibleConditionRows.map(entry => (
                              <tr
                                className="pf-v6-c-table__tr"
                                key={`${entry.clusterName}-${entry.cpName}-${entry.condition.type}-${entry.condition.reason ?? ''}-${entry.condition.lastTransitionTime ?? ''}`}
                              >
                                <td className="pf-v6-c-table__td" style={{ width: CONDITION_COL_WIDTHS[0] }}>
                                  {entry.clusterName}
                                </td>
                                <td className="pf-v6-c-table__td" style={{ width: CONDITION_COL_WIDTHS[1] }}>
                                  {entry.cpName}
                                </td>
                                <td className="pf-v6-c-table__td" style={{ width: CONDITION_COL_WIDTHS[2] }}>
                                  {entry.condition.type}
                                </td>
                                <td className="pf-v6-c-table__td" style={{ width: CONDITION_COL_WIDTHS[3] }}>
                                  {statusIcon(entry.condition.status)}
                                </td>
                                <td className="pf-v6-c-table__td" style={{ width: CONDITION_COL_WIDTHS[4] }}>
                                  {entry.condition.reason ?? '-'}
                                </td>
                                <td
                                  className="pf-v6-c-table__td"
                                  style={{
                                    width: CONDITION_COL_WIDTHS[5],
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap'
                                  }}
                                >
                                  {entry.condition.message ?? '-'}
                                </td>
                                <td className="pf-v6-c-table__td" style={{ width: CONDITION_COL_WIDTHS[6] }}>
                                  {entry.condition.lastTransitionTime ? (
                                    <Timestamp timestamp={entry.condition.lastTransitionTime} />
                                  ) : (
                                    '-'
                                  )}
                                </td>
                              </tr>
                            ))}
                            {condBottomSpacer > 0 && (
                              <tr>
                                <td colSpan={7} style={{ height: condBottomSpacer, padding: 0, border: 'none' }} />
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </CardBody>
              </Card>
            </GridItem>
          )}
        </Grid>
      </PageSection>
    </>
  );
};

const DiscoveredMeshDetailPage: FC = () => {
  const { t } = useKialiTranslation();
  const { meshID } = useParams<{ meshID: string }>();

  if (!meshID) {
    return (
      <PageSection>
        <EmptyState>
          <Title headingLevel="h2" size="lg">
            {t('Not Found')}
          </Title>
          <EmptyStateBody>{t('Invalid mesh URL. Expected /fleet-mesh/meshes/discovered/:meshID.')}</EmptyStateBody>
        </EmptyState>
      </PageSection>
    );
  }

  return <DiscoveredMeshDetailContent meshID={meshID} />;
};

/** Detail page for a discovered (unmanaged) mesh grouped by meshID. */
export default DiscoveredMeshDetailPage;
