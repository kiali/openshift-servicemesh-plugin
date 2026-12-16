import type { K8sCondition } from '../types/common';

export type StatusCategory = 'failure' | 'degraded' | 'healthy' | 'notReady' | 'unknown';
export type StatusColor = 'red' | 'orange' | 'green' | 'blue' | 'grey';

const categoryColor: Record<StatusCategory, StatusColor> = {
  degraded: 'orange',
  failure: 'red',
  healthy: 'green',
  notReady: 'blue',
  unknown: 'grey'
};

/** Numeric severity for sorting; higher = worse. */
export const STATUS_RANK: Record<StatusCategory, number> = {
  degraded: 3,
  failure: 4,
  healthy: 0,
  notReady: 2,
  unknown: 1
};

export function isConditionStale(condition: K8sCondition | undefined, generation: number | undefined): boolean {
  return (
    generation !== undefined && condition?.observedGeneration !== undefined && condition.observedGeneration < generation
  );
}

// Maps K8s condition reason codes to user-friendly English strings (also the i18n keys).
const friendlyReasons: Record<string, string> = {
  AllControlPlanesNotReady: 'All Control Planes Not Ready',
  CertificatePending: 'Certificate Pending',
  ClustersNotReady: 'Clusters Not Ready',
  DistributionPending: 'Distribution Pending',
  IstiodNotReady: 'Istiod Not Ready',
  MissingProductClaim: 'Missing Product Claim',
  NoAPIEndpoint: 'No API Endpoint',
  NoClustersSelected: 'No Clusters Selected',
  PlacementNotFound: 'Placement Not Found',
  ReconcileError: 'Reconcile Error',
  RemovalPending: 'Removal Pending',
  TokenPending: 'Token Pending'
};

// Backend reasons that indicate an in-progress state rather than a failure.
export const transientReasons = new Set([
  'CertificatePending',
  'DistributionPending',
  'RemovalPending',
  'TokenPending'
]);

// Display labels for True conditions; types not listed fall back to the raw type.
const trueLabels: Record<string, string> = {
  DiscoveryDistributed: 'Distributed',
  TrustDistributed: 'Distributed'
};

/** Explicit keys let the locale extractor see reason labels while unknown backend reasons remain readable. */
export function translateStatusLabel(label: string, t: (key: string) => string): string {
  switch (label) {
    case 'All Control Planes Not Ready':
      return t('All Control Planes Not Ready');
    case 'Certificate Pending':
      return t('Certificate Pending');
    case 'Clusters Not Ready':
      return t('Clusters Not Ready');
    case 'Distribution Pending':
      return t('Distribution Pending');
    case 'Distributed':
      return t('Distributed');
    case 'Istiod Not Ready':
      return t('Istiod Not Ready');
    case 'Missing Product Claim':
      return t('Missing Product Claim');
    case 'No API Endpoint':
      return t('No API Endpoint');
    case 'Placement Not Found':
      return t('Placement Not Found');
    case 'No Clusters Selected':
      return t('No Clusters Selected');
    case 'Reconcile Error':
      return t('Reconcile Error');
    case 'Removal Pending':
      return t('Removal Pending');
    case 'Token Pending':
      return t('Token Pending');
    default:
      // Unknown backend reason strings have no translations; return them as-is
      // rather than through t(), which would log a missing-key warning.
      return label;
  }
}

export function deriveStatus(
  conditions?: K8sCondition[],
  conditionType?: string
): { category: StatusCategory; color: StatusColor; label: string } {
  const status = (
    category: StatusCategory,
    label: string
  ): { category: StatusCategory; color: StatusColor; label: string } => ({
    category,
    color: categoryColor[category],
    label
  });

  if (!conditions || conditions.length === 0) {
    return status('unknown', 'Unknown');
  }

  const targetType = conditionType ?? 'Ready';
  const target = conditions.find(c => c.type === targetType);
  if (target) {
    if (target.status === 'True') {
      if (targetType === 'Ready') {
        const hasDegradedSecondary = conditions.some(c => c.type !== targetType && c.status === 'False');
        if (hasDegradedSecondary) {
          return status('degraded', 'Degraded');
        }
      }
      return status('healthy', trueLabels[targetType] ?? targetType);
    }
    if (target.status === 'Unknown') {
      return status('unknown', 'Unknown');
    }
    const reason = target.reason ?? `Not ${targetType}`;
    // Transient reasons are operations still in progress: the resource is not
    // ready yet rather than failed, so they map to the blue Not Ready bucket.
    return status(transientReasons.has(reason) ? 'notReady' : 'failure', friendlyReasons[reason] ?? reason);
  }

  const degraded = conditions.find(c => c.status !== 'True');
  if (degraded) {
    return status('degraded', degraded.reason ?? degraded.type);
  }

  return status('healthy', 'Healthy');
}

export function getStatusCategory(conditions?: K8sCondition[], conditionType?: string): StatusCategory {
  return deriveStatus(conditions, conditionType).category;
}

/** Returns a numeric severity for sorting: 0 (healthy) through 4 (failure). */
export function getStatusRank(conditions?: K8sCondition[], conditionType?: string): number {
  return STATUS_RANK[getStatusCategory(conditions, conditionType)];
}
