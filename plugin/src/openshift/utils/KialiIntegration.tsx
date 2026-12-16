import * as React from 'react';
import { consoleFetchJSON } from '@openshift-console/dynamic-plugin-sdk';
import { useNavigate } from 'react-router';

import { setRouter } from 'app/History';
import { store } from 'store/ConfigStore';

import { distributedTracingPluginConfig, netobservPluginConfig, pluginConfig } from '../components/KialiController';
import { refForKialiIstio } from './IstioResources';

export const NETOBSERV = 'netflow';
export const OSSM_CONSOLE = 'ossmconsole';

export const properties = {
  // 'plugin-config.json' is a resource mounted from a ConfigMap, so, the UI app can read config from that file
  pluginConfig: `/api/plugins/${OSSM_CONSOLE}/plugin-config.json`,
  // External
  distributedTracingPluginConfig: `/api/plugins/distributed-tracing-console-plugin/plugin-manifest.json`,
  netobservPluginConfig: `/api/plugins/netobserv-plugin/plugin-manifest.json`
};

type Observability = {
  instance: string;
  namespace: string;
  tenant?: string;
};
// This PluginConfig type should be mapped with the 'plugin-config.json' file
export type PluginConfig = {
  internal?: {
    techPreview?: boolean;
  };
  observability?: Observability;
};

interface PluginExtension {
  properties: Record<string, any>;
  type: string;
}

export interface OpenShiftPluginConfig {
  dependencies: Record<string, string>;
  description: string;
  displayName: string;
  extensions: PluginExtension[];
  name: string;
  version: string;
}

// Get OSSMC plugin config from 'plugin-config.json' resource
export const getPluginConfig = (): Promise<PluginConfig> => {
  return consoleFetchJSON(properties.pluginConfig);
};

export const getDistributedTracingPluginManifest = (): Promise<OpenShiftPluginConfig> => {
  return consoleFetchJSON(properties.distributedTracingPluginConfig);
};

export const getNetobservPluginManifest = (): Promise<OpenShiftPluginConfig> => {
  return consoleFetchJSON(properties.netobservPluginConfig);
};

// Set the router basename where OSSMC page is loaded
export const setRouterBasename = (pathname: string): void => {
  const ossmConsoleIndex = pathname.indexOf(`/${OSSM_CONSOLE}`);
  const basename = pathname.substring(0, ossmConsoleIndex);

  setRouter([{ element: <></> }], basename);
};

interface RouteContext {
  isNetobserv: boolean;
  path: string;
  urlParams: URLSearchParams;
  webParams: string;
}

const parseRouteContext = (kialiAction: string): RouteContext => {
  const netobservPrefix = '/netobserv';
  let action = kialiAction;
  let isNetobserv = false;

  if (action.startsWith(netobservPrefix)) {
    action = action.substring(netobservPrefix.length);
    isNetobserv = netobservPluginConfig && netobservPluginConfig.extensions.length > 0;
  }

  // Split action into path and query components
  // e.g. "/namespaces/my-ns/workloads/foo?tab=info" becomes:
  //   path: "/namespaces/my-ns/workloads/foo"
  //   webParams: "?tab=info" (includes '?' for appending to URLs)
  //   urlParams: URLSearchParams for easy param access
  const queryIndex = action.indexOf('?');
  const path = queryIndex > -1 ? action.substring(0, queryIndex) : action;
  const webParams = queryIndex > -1 ? action.substring(queryIndex) : '';
  const urlParams = new URLSearchParams(queryIndex > -1 ? action.substring(queryIndex + 1) : '');

  return { path, webParams, urlParams, isNetobserv };
};

const kindToK8sResource = (kind: string): string => {
  const mapping: Record<string, string> = {
    CronJob: 'cronjobs',
    DaemonSet: 'daemonsets',
    Deployment: 'deployments',
    DeploymentConfig: 'deploymentconfigs',
    Job: 'jobs',
    Pod: 'pods',
    ReplicaSet: 'replicasets',
    StatefulSet: 'statefulsets'
  };
  const resource = mapping[kind];
  if (!resource) {
    console.warn(`Unknown workload kind "${kind}", falling back to deployments`);
    return 'deployments';
  }
  return resource;
};

const handleGraphRoute = ({ path, webParams }: RouteContext): string => {
  return (
    path
      .replace(/^\/graph\/node\/namespaces/, `/${OSSM_CONSOLE}/graph/ns`)
      .replace(/^\/graph\/namespaces/, `/${OSSM_CONSOLE}/graph`) + webParams
  );
};

const handleMeshRoute = ({ path, webParams }: RouteContext): string => {
  return path.replace(/^\/mesh/, `/${OSSM_CONSOLE}/mesh`) + webParams;
};

const handleTroubleshootingRoute = ({ path, webParams }: RouteContext): string => {
  return path.replace(/^\/troubleshooting/, `/${OSSM_CONSOLE}/troubleshooting`) + webParams;
};

const handleApplicationsRoute = ({ path, webParams }: RouteContext): string => {
  return path.replace(/^\/applications/, `/${OSSM_CONSOLE}/applications`) + webParams;
};

const handleWorkloadsRoute = ({ path, webParams }: RouteContext): string => {
  return path.replace(/^\/workloads/, `/${OSSM_CONSOLE}/workloads`) + webParams;
};

const handleServicesRoute = ({ path, webParams }: RouteContext): string => {
  return path.replace(/^\/services/, `/${OSSM_CONSOLE}/services`) + webParams;
};

const handleIstioRoute = ({ path, webParams }: RouteContext): string => {
  return path.replace(/^\/istio/, `/${OSSM_CONSOLE}/istio`) + webParams;
};

const handleNamespacesRoute = ({ path, webParams, urlParams, isNetobserv }: RouteContext): string => {
  const pathSegments = path.split('/');
  const namespace = pathSegments[2] ?? '';
  const detail = pathSegments.length > 3 ? `/${pathSegments.slice(3).join('/')}` : '';

  if (detail.startsWith('/applications')) {
    const application = detail.substring('/applications/'.length);
    if (!application) {
      return `/${OSSM_CONSOLE}/applications?namespaces=${namespace}`;
    }
    return `/${OSSM_CONSOLE}/applications/${namespace}/${application}${webParams}`;
  }

  if (detail.startsWith('/workloads')) {
    const workload = detail.substring('/workloads/'.length);
    if (!workload) {
      return `/${OSSM_CONSOLE}/workloads?namespaces=${namespace}`;
    }
    const target = isNetobserv ? NETOBSERV : OSSM_CONSOLE;
    const kind = urlParams.get('type') ?? 'Deployment';
    const k8sResource = kindToK8sResource(kind);
    urlParams.delete('type');
    const cleanParams = urlParams.toString() ? `?${urlParams.toString()}` : '';
    return `/k8s/ns/${namespace}/${k8sResource}/${workload}/${target}${cleanParams}`;
  }

  if (detail.startsWith('/services')) {
    const service = detail.substring('/services/'.length);
    if (!service) {
      return `/${OSSM_CONSOLE}/services?namespaces=${namespace}`;
    }
    if (urlParams.get('type') === 'External') {
      const params = urlParams.toString() ? `?${urlParams.toString()}` : '';
      return `/${OSSM_CONSOLE}/services/${namespace}/${service}${params}`;
    }
    return `/k8s/ns/${namespace}${detail}/${OSSM_CONSOLE}${webParams}`;
  }

  if (detail.startsWith('/istio')) {
    const istioUrl = refForKialiIstio(detail);
    if (istioUrl.length === 0) {
      return `/${OSSM_CONSOLE}/istio`;
    }
    return `/k8s/ns/${namespace}${istioUrl}/${OSSM_CONSOLE}${webParams}`;
  }

  if (namespace) {
    return `/k8s/cluster/projects/${namespace}/${OSSM_CONSOLE}`;
  }

  return `/${OSSM_CONSOLE}/namespaces${webParams}`;
};

const handleTracingRoute = ({ urlParams }: RouteContext): string | null => {
  if (distributedTracingPluginConfig && distributedTracingPluginConfig.extensions.length > 0 && pluginConfig) {
    let observabilityData: Observability | null = null;

    if (pluginConfig.observability) {
      observabilityData = {
        instance: pluginConfig.observability.instance,
        namespace: pluginConfig.observability.namespace,
        tenant: pluginConfig.observability.tenant
      };
    } else {
      const tracingInfo = store.getState().tracingState.info;
      if (tracingInfo) {
        observabilityData = parseTempoUrl(tracingInfo.internalURL);
      }
    }

    if (observabilityData) {
      const params = new URLSearchParams();
      params.set('namespace', observabilityData.namespace);
      params.set('name', observabilityData.instance);
      if (observabilityData.tenant) {
        params.set('tenant', observabilityData.tenant);
      }

      const trace = urlParams.get('trace');
      if (trace && trace !== 'undefined') {
        return `/observe/traces/${trace}?${params.toString()}`;
      }
      params.set('q', '{}');
      params.set('limit', '20');
      return `/observe/traces?${params.toString()}`;
    }
  } else {
    // External tracing URL: full page reload is intentional since the target is outside the SPA
    const url = urlParams.get('url');
    if (url) {
      window.location.href = url;
    }
  }
  return null;
};

type RouteHandler = (ctx: RouteContext) => string | null;

const routeHandlers: Array<{ handler: RouteHandler; prefix: string }> = [
  { prefix: '/graph', handler: handleGraphRoute },
  { prefix: '/mesh', handler: handleMeshRoute },
  { prefix: '/troubleshooting', handler: handleTroubleshootingRoute },
  { prefix: '/applications', handler: handleApplicationsRoute },
  { prefix: '/workloads', handler: handleWorkloadsRoute },
  { prefix: '/services', handler: handleServicesRoute },
  { prefix: '/istio', handler: handleIstioRoute },
  { prefix: '/namespaces', handler: handleNamespacesRoute },
  { prefix: '/tracing', handler: handleTracingRoute }
];

export const resolveConsoleUrl = (kialiAction: string): string | null => {
  const context = parseRouteContext(kialiAction);

  for (const { prefix, handler } of routeHandlers) {
    if (context.path.startsWith(prefix)) {
      return handler(context);
    }
  }
  return null;
};

// This listener is responsible to receive the Kiali event that is sent inside the React page to the plugin.
// When users "click" a link in Kiali, there is no navigation in the Kiali side; an event is sent to the parent.
// The "plugin" is responsible to "navigate" to the proper page in the OpenShift Console with the proper context.
export const useInitKialiListeners = (): void => {
  const navigate = useNavigate();
  // Store navigate in a ref so the message listener always uses the latest
  // function without needing it in the useEffect dependency array, avoiding
  // unnecessary listener teardown/re-registration on every render.
  const navigateRef = React.useRef(navigate);
  navigateRef.current = navigate;

  React.useEffect(() => {
    const kialiListener = (ev: MessageEvent): void => {
      if (typeof ev.data !== 'string') {
        return;
      }

      const consoleUrl = resolveConsoleUrl(ev.data);

      if (consoleUrl) {
        setTimeout(() => navigateRef.current(consoleUrl), 0);
      }
    };

    window.addEventListener('message', kialiListener);
    return () => window.removeEventListener('message', kialiListener);
  }, []);
};

export function parseTempoUrl(url: string): Observability | null {
  const regex = /https?:\/\/tempo-([a-zA-Z0-9-]+?)(?:-gateway)?\.([a-zA-Z0-9-]+)\..*\/api\/traces\/v1(?:\/([^/]+))?/;
  const match = url.match(regex);

  if (!match) {
    const nonTenantRegex = /https?:\/\/tempo-([a-zA-Z0-9-]+?)(?:-query-frontend)?\.([a-zA-Z0-9-]+)\..*(?:\/([^/]+))?/;
    const nonTenantMatch = url.match(nonTenantRegex);

    if (!nonTenantMatch) return null;
    return {
      instance: nonTenantMatch[1] ?? '',
      namespace: nonTenantMatch[2] ?? ''
    };
  }

  return {
    instance: match[1] ?? '',
    namespace: match[2] ?? '',
    tenant: match[3]
  };
}
