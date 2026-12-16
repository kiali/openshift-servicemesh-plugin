import { useEffect, useMemo, useState } from 'react';
import type { FC } from 'react';
import { useParams, Link } from 'react-router';
import { fleetK8sGet } from '@stolostron/multicluster-sdk';
import { Timestamp } from '@openshift-console/dynamic-plugin-sdk';
import {
  Alert,
  Breadcrumb,
  BreadcrumbItem,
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
import type { Istio } from '../types/istio';
import { istioModel } from '../types/istio';
import { getFromEnrichmentCache, setInEnrichmentCache } from '../hooks/useEnrichedControlPlanes';
import { useMultiClusterMeshes } from '../hooks/useMultiClusterMeshes';
import { useDiscoveredKialis } from '../hooks/useDiscoveredKialis';
import { useManagedClusterMap } from '../hooks/useManagedClusterMap';
import { resolveControlPlaneObservabilityLink } from '../utils/kialiLinkUtils';
import { isObservabilityDataReady } from '../utils/observabilityReady';
import { buildMcmIndex, lookupMcm } from '../utils/correlateMCM';
import { clusterDetailLink } from '../utils/linkUtils';
import { ConditionsTable } from './ConditionsTable';
import { MeshStatus } from './MeshStatus';
import { CP_TYPES } from '../utils/cpTypeSegment';
import type { CpType } from '../utils/cpTypeSegment';
import { useKialiTranslation } from 'utils/I18nUtils';
import ObservabilityCard from './ObservabilityCard';
import { HelpHint } from './HelpHint';

interface FleetRequestError {
  code?: number;
  response?: { status?: number };
  statusCode?: number;
}

const ControlPlaneDetailContent: FC<{ cluster: string; name: string; type: CpType }> = ({ cluster, name, type }) => {
  const { t } = useKialiTranslation();
  const cachedIstio = getFromEnrichmentCache(cluster, name);
  const [fetchedIstio, setFetchedIstio] = useState<Istio | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const [mcms] = useMultiClusterMeshes();
  const mcmIndex = useMemo(() => buildMcmIndex(mcms ?? []), [mcms]);
  const [managedClusterMap, managedClustersLoaded] = useManagedClusterMap();

  const istio = fetchedIstio !== undefined ? fetchedIstio : (cachedIstio ?? null);
  const loaded = cachedIstio !== undefined || fetchedIstio !== undefined;

  useEffect(() => {
    let cancelled = false;
    const hadCache = getFromEnrichmentCache(cluster, name) !== undefined;

    fleetK8sGet<Istio>({ model: istioModel, name, cluster })
      .then(r => {
        // Cache write is intentionally outside the cancelled guard: valid data
        // should warm the shared cache even if the user navigated away, so other
        // pages benefit from the fetch without re-requesting.
        setInEnrichmentCache(cluster, name, r);
        if (!cancelled) {
          setFetchedIstio(r);
        }
      })
      .catch(e => {
        if (!cancelled) {
          if (!hadCache) {
            setError(e);
            setFetchedIstio(null);
          } else {
            setRefreshError(e);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cluster, name]);

  const cpNamespace = istio?.spec?.namespace;
  const scopeFilter = useMemo(() => (cpNamespace ? [{ cluster, namespace: cpNamespace }] : []), [cluster, cpNamespace]);
  const {
    kialis,
    loaded: discoveredKialisLoaded,
    ossmcs
  } = useDiscoveredKialis(scopeFilter.length > 0 ? scopeFilter : undefined);
  const observabilityReady = isObservabilityDataReady(managedClustersLoaded, discoveredKialisLoaded);
  const kialiLinks = useMemo(() => {
    if (!observabilityReady) {
      return [];
    }
    const link = resolveControlPlaneObservabilityLink(
      { clusterName: cluster, controlPlaneNamespace: cpNamespace, istioCrName: name },
      kialis,
      ossmcs,
      managedClusterMap
    );
    return link.standaloneUrl || link.ossmcUrl ? [link] : [];
  }, [cluster, cpNamespace, kialis, managedClusterMap, name, observabilityReady, ossmcs]);

  if (!loaded) {
    return (
      <PageSection>
        <Spinner aria-label={t('Loading control plane')} />
      </PageSection>
    );
  }

  if (error) {
    const err = error as FleetRequestError;
    const is404 = err.response?.status === 404 || err.statusCode === 404 || err.code === 404;
    return (
      <PageSection>
        <EmptyState>
          <Title headingLevel="h2" size="lg">
            {is404 ? t('Control plane not found') : t('Error loading control plane')}
          </Title>
          <EmptyStateBody>
            {is404
              ? t('Istio "{{name}}" was not found on cluster "{{cluster}}".', { name, cluster })
              : t('An unexpected error occurred.')}
          </EmptyStateBody>
        </EmptyState>
      </PageSection>
    );
  }

  if (!istio) return null;
  const spec = istio.spec;
  const conditions = istio.status?.conditions ?? [];
  const meshID = spec.values?.global?.meshID;
  const network = spec.values?.global?.network;
  const multiClusterName = spec.values?.global?.multiCluster?.clusterName;
  const matchedMCM = lookupMcm(mcmIndex, cluster, spec.namespace);

  return (
    <>
      <PageSection>
        <Breadcrumb>
          <BreadcrumbItem>
            <Link to="/fleet-mesh/control-planes">{t('Control Planes')}</Link>
          </BreadcrumbItem>
          <BreadcrumbItem>
            {{ managed: t('Managed'), discovered: t('Discovered'), standalone: t('Standalone') }[type]}
          </BreadcrumbItem>
          <BreadcrumbItem isActive>{`${cluster} / ${name}`}</BreadcrumbItem>
        </Breadcrumb>
        <Flex alignItems={{ default: 'alignItemsCenter' }} style={{ marginTop: '1rem' }}>
          <FlexItem>
            <Title headingLevel="h1">{name}</Title>
          </FlexItem>
          <FlexItem>
            {conditions.length > 0 ? (
              <MeshStatus conditions={conditions} conditionType="Ready" />
            ) : (
              <Label color="grey">{t('Unknown')}</Label>
            )}
          </FlexItem>
        </Flex>
      </PageSection>

      <PageSection>
        <Grid hasGutter>
          {!!refreshError && (
            <GridItem span={12}>
              <Alert variant="warning" isInline title={t('Data may be stale — background refresh failed.')} />
            </GridItem>
          )}
          <GridItem span={12}>
            <Card isCompact>
              <CardBody>
                <DescriptionList isCompact columnModifier={{ default: '2Col' }}>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip
                        content={t(
                          'The identity shared by the control planes of the mesh this control plane belongs to. Links to the mesh detail page.'
                        )}
                      >
                        <span>
                          <strong>{t('Mesh ID')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>
                      {meshID ? (
                        matchedMCM ? (
                          <Link
                            to={`/fleet-mesh/meshes/managed/${encodeURIComponent(matchedMCM.namespace)}/${encodeURIComponent(matchedMCM.name)}`}
                          >
                            {meshID}
                          </Link>
                        ) : (
                          <Link to={`/fleet-mesh/meshes/discovered/${encodeURIComponent(meshID)}`}>{meshID}</Link>
                        )
                      ) : (
                        '-'
                      )}
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip
                        content={t(
                          'The Istio network identity of the cluster hosting this control plane, used for split-horizon DNS.'
                        )}
                      >
                        <span>
                          <strong>{t('Network')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>{network ?? '-'}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip
                        content={t(
                          'The managed cluster where this control plane runs. Links to the ACM cluster detail page.'
                        )}
                      >
                        <span>
                          <strong>{t('Cluster')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>
                      <Link to={clusterDetailLink(cluster)}>{cluster}</Link>
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip content={t('The namespace where the control plane runs on its cluster.')}>
                        <span>
                          <strong>{t('Control Plane Namespace')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>{spec.namespace}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip content={t('The Istio version this control plane runs.')}>
                        <span>
                          <strong>{t('Version')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>{spec.version ?? '-'}</DescriptionListDescription>
                  </DescriptionListGroup>
                  <DescriptionListGroup>
                    <DescriptionListTerm>
                      <Tooltip content={t('When the Istio custom resource was created.')}>
                        <span>
                          <strong>{t('Created')}</strong> <HelpHint />
                        </span>
                      </Tooltip>
                    </DescriptionListTerm>
                    <DescriptionListDescription>
                      <Timestamp timestamp={istio.metadata?.creationTimestamp ?? ''} />
                    </DescriptionListDescription>
                  </DescriptionListGroup>
                  {multiClusterName && (
                    <DescriptionListGroup>
                      <DescriptionListTerm>
                        <Tooltip
                          content={t(
                            'The cluster name configured in the Istio values, used to identify this cluster within the mesh.'
                          )}
                        >
                          <span>
                            <strong>{t('Cluster Name (Istio)')}</strong> <HelpHint />
                          </span>
                        </Tooltip>
                      </DescriptionListTerm>
                      <DescriptionListDescription>{multiClusterName}</DescriptionListDescription>
                    </DescriptionListGroup>
                  )}
                </DescriptionList>
              </CardBody>
            </Card>
          </GridItem>

          <GridItem span={12}>
            <ObservabilityCard links={kialiLinks} loaded={observabilityReady} />
          </GridItem>

          {conditions.length > 0 && (
            <GridItem span={12}>
              <Card isCompact>
                <CardTitle>
                  <strong>{t('Conditions')}</strong>
                </CardTitle>
                <CardBody>
                  <ConditionsTable conditions={conditions} />
                </CardBody>
              </Card>
            </GridItem>
          )}
        </Grid>
      </PageSection>
    </>
  );
};

const ControlPlaneDetailPage: FC = () => {
  const { t } = useKialiTranslation();
  const { type, cluster, name } = useParams<{ cluster: string; name: string; type: string }>();

  if (!type || !cluster || !name || !CP_TYPES.includes(type as CpType)) {
    return (
      <PageSection>
        <EmptyState>
          <Title headingLevel="h2" size="lg">
            {t('Not Found')}
          </Title>
          <EmptyStateBody>{t('Invalid URL. Expected /fleet-mesh/control-planes/:type/:cluster/:name.')}</EmptyStateBody>
        </EmptyState>
      </PageSection>
    );
  }

  return <ControlPlaneDetailContent key={`${cluster}/${name}`} cluster={cluster} name={name} type={type as CpType} />;
};

/** Detail page for a single Istio control plane, reached via /fleet-mesh/control-planes/:type/:cluster/:name. */
export default ControlPlaneDetailPage;
