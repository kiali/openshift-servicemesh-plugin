import { deriveStatus, getStatusRank } from '../statusUtils';
import type { K8sCondition } from '../../types/common';

function makeCondition(type: string, status: 'True' | 'False' | 'Unknown', reason?: string): K8sCondition {
  return { lastTransitionTime: undefined, message: undefined, reason, status, type };
}

describe('deriveStatus', () => {
  it('returns Unknown/grey when conditions are undefined', () => {
    expect(deriveStatus(undefined)).toEqual({ color: 'grey', label: 'Unknown' });
  });

  it('returns Unknown/grey when conditions array is empty', () => {
    expect(deriveStatus([])).toEqual({ color: 'grey', label: 'Unknown' });
  });

  it('returns green when Ready is True with no secondary failures', () => {
    expect(deriveStatus([makeCondition('Ready', 'True')])).toEqual({ color: 'green', label: 'Ready' });
  });

  it('returns Degraded/orange when Ready is True but a secondary condition is False', () => {
    expect(deriveStatus([makeCondition('Ready', 'True'), makeCondition('SomeOther', 'False')])).toEqual({
      color: 'orange',
      label: 'Degraded'
    });
  });

  it('returns Unknown/grey when Ready is Unknown', () => {
    expect(deriveStatus([makeCondition('Ready', 'Unknown')])).toEqual({ color: 'grey', label: 'Unknown' });
  });

  it('returns a friendly reason when available', () => {
    expect(deriveStatus([makeCondition('Ready', 'False', 'ClustersNotReady')])).toEqual({
      color: 'red',
      label: 'Clusters Not Ready'
    });
  });

  it('returns orange with the friendly label for a transient TrustDistributed reason', () => {
    expect(
      deriveStatus([makeCondition('TrustDistributed', 'False', 'CertificatePending')], 'TrustDistributed')
    ).toEqual({
      color: 'orange',
      label: 'Certificate Pending'
    });
    expect(
      deriveStatus([makeCondition('TrustDistributed', 'False', 'DistributionPending')], 'TrustDistributed')
    ).toEqual({
      color: 'orange',
      label: 'Distribution Pending'
    });
  });

  it('returns the display label for TrustDistributed=True', () => {
    expect(deriveStatus([makeCondition('TrustDistributed', 'True')], 'TrustDistributed')).toEqual({
      color: 'green',
      label: 'Distributed'
    });
  });

  it('labels Placement failures from the add-on', () => {
    expect(deriveStatus([makeCondition('Ready', 'False', 'PlacementNotFound')])).toEqual({
      color: 'red',
      label: 'Placement Not Found'
    });
    expect(deriveStatus([makeCondition('Ready', 'False', 'NoClustersSelected')])).toEqual({
      color: 'red',
      label: 'No Clusters Selected'
    });
  });

  it('labels the per-cluster removal grace period as transient', () => {
    expect(deriveStatus([makeCondition('PlacementSelected', 'False', 'RemovalPending')], 'PlacementSelected')).toEqual({
      color: 'orange',
      label: 'Removal Pending'
    });
  });

  it('labels the per-cluster endpoint discovery conditions from the add-on', () => {
    expect(deriveStatus([makeCondition('DiscoveryDistributed', 'True')], 'DiscoveryDistributed')).toEqual({
      color: 'green',
      label: 'Distributed'
    });
    expect(
      deriveStatus([makeCondition('DiscoveryDistributed', 'False', 'TokenPending')], 'DiscoveryDistributed')
    ).toEqual({ color: 'orange', label: 'Token Pending' });
    expect(
      deriveStatus([makeCondition('DiscoveryDistributed', 'False', 'DistributionPending')], 'DiscoveryDistributed')
    ).toEqual({ color: 'orange', label: 'Distribution Pending' });
    expect(
      deriveStatus([makeCondition('DiscoveryDistributed', 'False', 'NoAPIEndpoint')], 'DiscoveryDistributed')
    ).toEqual({ color: 'red', label: 'No API Endpoint' });
  });

  it('falls back to raw reason when not in friendlyReasons', () => {
    expect(deriveStatus([makeCondition('Ready', 'False', 'WeirdReason')])).toEqual({
      color: 'red',
      label: 'WeirdReason'
    });
  });

  it('falls back to Not <type> when reason is absent', () => {
    expect(deriveStatus([makeCondition('Ready', 'False')])).toEqual({ color: 'red', label: 'Not Ready' });
  });

  it('returns Healthy/green when all conditions are True and Ready is absent', () => {
    expect(deriveStatus([makeCondition('Reconciled', 'True')])).toEqual({ color: 'green', label: 'Healthy' });
  });

  it('returns the condition status for a custom conditionType', () => {
    expect(deriveStatus([makeCondition('Installed', 'True')], 'Installed')).toEqual({
      color: 'green',
      label: 'Installed'
    });
  });
});

describe('getStatusRank', () => {
  it('returns 0 for green (healthy)', () => {
    expect(getStatusRank([makeCondition('Ready', 'True')])).toBe(0);
  });

  it('returns 1 for grey (unknown)', () => {
    expect(getStatusRank([makeCondition('Ready', 'Unknown')])).toBe(1);
  });

  it('returns 2 for orange (degraded)', () => {
    expect(getStatusRank([makeCondition('Ready', 'True'), makeCondition('Secondary', 'False')])).toBe(2);
  });

  it('returns 3 for red (not ready)', () => {
    expect(getStatusRank([makeCondition('Ready', 'False')])).toBe(3);
  });

  it('returns 2 for a transient reason (pending, not failed)', () => {
    expect(getStatusRank([makeCondition('TrustDistributed', 'False', 'CertificatePending')], 'TrustDistributed')).toBe(
      2
    );
    expect(getStatusRank([makeCondition('TrustDistributed', 'False', 'DistributionPending')], 'TrustDistributed')).toBe(
      2
    );
    expect(getStatusRank([makeCondition('PlacementSelected', 'False', 'RemovalPending')], 'PlacementSelected')).toBe(2);
    expect(
      getStatusRank([makeCondition('DiscoveryDistributed', 'False', 'TokenPending')], 'DiscoveryDistributed')
    ).toBe(2);
  });

  it('returns 1 for undefined conditions', () => {
    expect(getStatusRank(undefined)).toBe(1);
  });
});
