import type { K8sCondition } from '../types/common';
import type { EnrichedControlPlane } from '../types/istio';
import { STATUS_RANK, getStatusRank } from '../utils/statusUtils';

export function worstConditions(planes: EnrichedControlPlane[]): {
  conditions: K8sCondition[] | undefined;
  rank: number;
} {
  let worstRank = -1;
  let worst: K8sCondition[] | undefined;
  for (const cp of planes) {
    const rank = getStatusRank(cp.status?.conditions);
    if (rank > worstRank) {
      worstRank = rank;
      worst = cp.status?.conditions;
    }
  }
  return { conditions: worst, rank: worstRank === -1 ? STATUS_RANK.unknown : worstRank };
}

/**
 * Merges a managed mesh's own conditions with the status of its member control
 * planes: a partial control plane outage degrades the mesh, and only a full
 * outage (every correlated control plane unhealthy) marks it not ready. Control
 * planes with unknown status never worsen the mesh, and a mesh with no
 * correlated planes keeps its MCM status unchanged.
 */
export function mergeManagedMeshStatus(
  mcmConditions: K8sCondition[] | undefined,
  planes: EnrichedControlPlane[]
): { conditions: K8sCondition[] | undefined; rank: number } {
  const mcmRank = getStatusRank(mcmConditions);
  // A failed MCM cannot be worsened by control planes (failure is the max
  // severity), so the plane list is not examined at all in that case.
  if (mcmRank === STATUS_RANK.failure || planes.length === 0) {
    return { conditions: mcmConditions, rank: mcmRank };
  }

  // Single pass with early exit: once both an unhealthy and a not-unhealthy
  // plane have been seen, the outcome is Degraded regardless of what remains,
  // so the rest of a large plane list is never examined. Only the all-unhealthy
  // and no-unhealthy outcomes require scanning the full list.
  let sawUnhealthy = false;
  let sawNotUnhealthy = false;
  for (const cp of planes) {
    // Not Ready or worse (Not Ready, Degraded, Failure) counts as unhealthy.
    if (getStatusRank(cp.status?.conditions) >= STATUS_RANK.notReady) {
      sawUnhealthy = true;
    } else {
      sawNotUnhealthy = true;
    }
    if (sawUnhealthy && sawNotUnhealthy) break;
  }

  let cpRank = STATUS_RANK.healthy;
  if (sawUnhealthy) {
    cpRank = sawNotUnhealthy ? STATUS_RANK.degraded : STATUS_RANK.failure;
  }

  if (cpRank <= mcmRank) {
    return { conditions: mcmConditions, rank: mcmRank };
  }

  if (cpRank === STATUS_RANK.failure) {
    return {
      conditions: [
        {
          message: 'All control planes are not ready',
          reason: 'AllControlPlanesNotReady',
          status: 'False',
          type: 'Ready'
        }
      ],
      rank: STATUS_RANK.failure
    };
  }
  return {
    conditions: [
      { status: 'True', type: 'Ready' },
      {
        message: 'Some control planes are not ready',
        reason: 'SomeControlPlanesNotReady',
        status: 'False',
        type: 'ControlPlanesHealthy'
      }
    ],
    rank: STATUS_RANK.degraded
  };
}
