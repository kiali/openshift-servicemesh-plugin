import type { K8sGroupVersionKind, K8sResourceCommon } from '@openshift-console/dynamic-plugin-sdk';
import type { K8sCondition } from './common';

export const certificateGroupVersionKind: K8sGroupVersionKind = {
  group: 'cert-manager.io',
  version: 'v1',
  kind: 'Certificate'
};

export interface CertificateSpec {
  // Go duration strings, e.g. "1440h0m0s" for the add-on's 60-day CA certificates.
  duration?: string;
  renewBefore?: string;
}

export interface CertificateStatus {
  conditions?: K8sCondition[];
  notAfter?: string;
  renewalTime?: string;
}

export interface Certificate extends K8sResourceCommon {
  spec?: CertificateSpec;
  status?: CertificateStatus;
}
