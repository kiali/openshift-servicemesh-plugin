import * as actualIstioResources from '../IstioResources' with { rstest: 'importActual' };
import { parseTempoUrl, resolveConsoleUrl } from '../KialiIntegration';

const controllerState = rstest.hoisted(() => ({
  distributedTracingPluginConfig: undefined as unknown,
  netobservPluginConfig: undefined as unknown,
  pluginConfig: undefined as unknown
}));

const storeGetState = rstest.hoisted(() =>
  rstest.fn(() => ({ tracingState: { info: null as Record<string, unknown> | null } }))
);

rstest.mock('../../components/KialiController', () => ({
  get distributedTracingPluginConfig() {
    return controllerState.distributedTracingPluginConfig;
  },
  get netobservPluginConfig() {
    return controllerState.netobservPluginConfig;
  },
  get pluginConfig() {
    return controllerState.pluginConfig;
  }
}));

rstest.mock('react-router', () => ({
  useNavigate: rstest.fn(),
  createBrowserRouter: rstest.fn(() => ({})),
  createHashRouter: rstest.fn(() => ({})),
  createMemoryRouter: rstest.fn(() => ({}))
}));

rstest.mock('app/History', () => ({
  setRouter: rstest.fn()
}));

rstest.mock('../IstioResources', () => ({
  refForKialiIstio: rstest.fn(actualIstioResources.refForKialiIstio)
}));

rstest.mock('store/ConfigStore', () => ({
  store: { getState: storeGetState, dispatch: rstest.fn(), subscribe: rstest.fn() }
}));

describe('resolveConsoleUrl', () => {
  describe('applications route', () => {
    test('should map /applications to /ossmconsole/applications', () => {
      expect(resolveConsoleUrl('/applications')).toEqual('/ossmconsole/applications');
    });

    test('should preserve query parameters', () => {
      expect(resolveConsoleUrl('/applications?namespaces=bookinfo')).toEqual(
        '/ossmconsole/applications?namespaces=bookinfo'
      );
    });
  });

  describe('namespaces route', () => {
    test('should map /namespaces to /ossmconsole/namespaces', () => {
      expect(resolveConsoleUrl('/namespaces')).toEqual('/ossmconsole/namespaces');
    });

    test('should map /namespaces/bookinfo to OpenShift Project Service Mesh tab', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo')).toEqual('/k8s/cluster/projects/bookinfo/ossmconsole');
    });

    test('should map namespace application detail to ossmconsole application detail page', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/applications/reviews')).toEqual(
        '/ossmconsole/applications/bookinfo/reviews'
      );
    });

    test('should preserve query parameters on namespace application detail', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/applications/reviews?clusterName=west')).toEqual(
        '/ossmconsole/applications/bookinfo/reviews?clusterName=west'
      );
    });

    test('should fall back to applications list when application name is empty', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/applications')).toEqual(
        '/ossmconsole/applications?namespaces=bookinfo'
      );
    });

    test('should map namespace workload detail to k8s deployment URL', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/reviews-v1')).toEqual(
        '/k8s/ns/bookinfo/deployments/reviews-v1/ossmconsole'
      );
    });

    test('should fall back to workloads list when workload name is empty', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads')).toEqual('/ossmconsole/workloads?namespaces=bookinfo');
    });

    test('should route workload detail to correct k8s resource type when type param is provided', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-rs?type=ReplicaSet')).toEqual(
        '/k8s/ns/bookinfo/replicasets/my-rs/ossmconsole'
      );
    });

    test('should route StatefulSet workload to statefulsets resource', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-sts?type=StatefulSet')).toEqual(
        '/k8s/ns/bookinfo/statefulsets/my-sts/ossmconsole'
      );
    });

    test('should route DaemonSet workload to daemonsets resource', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-ds?type=DaemonSet')).toEqual(
        '/k8s/ns/bookinfo/daemonsets/my-ds/ossmconsole'
      );
    });

    test('should route DeploymentConfig workload to deploymentconfigs resource', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-dc?type=DeploymentConfig')).toEqual(
        '/k8s/ns/bookinfo/deploymentconfigs/my-dc/ossmconsole'
      );
    });

    test('should route CronJob workload to cronjobs resource', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-cj?type=CronJob')).toEqual(
        '/k8s/ns/bookinfo/cronjobs/my-cj/ossmconsole'
      );
    });

    test('should route Job workload to jobs resource', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-job?type=Job')).toEqual(
        '/k8s/ns/bookinfo/jobs/my-job/ossmconsole'
      );
    });

    test('should route Pod workload to pods resource', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-pod?type=Pod')).toEqual(
        '/k8s/ns/bookinfo/pods/my-pod/ossmconsole'
      );
    });

    test('should fall back to deployments for unknown workload type', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-wl?type=UnknownKind')).toEqual(
        '/k8s/ns/bookinfo/deployments/my-wl/ossmconsole'
      );
    });

    test('should preserve other query parameters when stripping workload type', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/workloads/my-rs?type=ReplicaSet&clusterName=west')).toEqual(
        '/k8s/ns/bookinfo/replicasets/my-rs/ossmconsole?clusterName=west'
      );
    });

    test('should map namespace service detail to k8s service URL', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/services/reviews')).toEqual(
        '/k8s/ns/bookinfo/services/reviews/ossmconsole'
      );
    });

    test('should fall back to services list when service name is empty', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/services')).toEqual('/ossmconsole/services?namespaces=bookinfo');
    });

    test('should route external services to ossmconsole service detail page', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/services/host.com?type=External')).toEqual(
        '/ossmconsole/services/bookinfo/host.com?type=External'
      );
    });

    test('should preserve other query parameters for external services', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/services/host.com?type=External&clusterName=west')).toEqual(
        '/ossmconsole/services/bookinfo/host.com?type=External&clusterName=west'
      );
    });

    test('should preserve query parameters on namespaces fallback', () => {
      expect(resolveConsoleUrl('/namespaces?duration=60')).toEqual('/ossmconsole/namespaces?duration=60');
    });
  });

  describe('graph route', () => {
    test('should map graph/namespaces to ossmconsole/graph', () => {
      expect(resolveConsoleUrl('/graph/namespaces')).toEqual('/ossmconsole/graph');
    });

    test('should map graph/node/namespaces to ossmconsole/graph/ns', () => {
      expect(resolveConsoleUrl('/graph/node/namespaces')).toEqual('/ossmconsole/graph/ns');
    });

    test('should preserve query parameters', () => {
      expect(resolveConsoleUrl('/graph/namespaces?duration=60')).toEqual('/ossmconsole/graph?duration=60');
    });
  });

  describe('mesh route', () => {
    test('should map /mesh to /ossmconsole/mesh', () => {
      expect(resolveConsoleUrl('/mesh')).toEqual('/ossmconsole/mesh');
    });

    test('should preserve query parameters', () => {
      expect(resolveConsoleUrl('/mesh?tab=overview')).toEqual('/ossmconsole/mesh?tab=overview');
    });
  });

  describe('troubleshooting route', () => {
    test('should map /troubleshooting to /ossmconsole/troubleshooting', () => {
      expect(resolveConsoleUrl('/troubleshooting')).toEqual('/ossmconsole/troubleshooting');
    });

    test('should preserve query parameters', () => {
      expect(resolveConsoleUrl('/troubleshooting?showIgnored=true&refresh=60000')).toEqual(
        '/ossmconsole/troubleshooting?showIgnored=true&refresh=60000'
      );
    });
  });

  describe('workloads route', () => {
    test('should map /workloads to /ossmconsole/workloads', () => {
      expect(resolveConsoleUrl('/workloads')).toEqual('/ossmconsole/workloads');
    });

    test('should preserve query parameters on /workloads', () => {
      expect(resolveConsoleUrl('/workloads?namespaces=bookinfo')).toEqual('/ossmconsole/workloads?namespaces=bookinfo');
    });
  });

  describe('services route', () => {
    test('should map /services to /ossmconsole/services', () => {
      expect(resolveConsoleUrl('/services')).toEqual('/ossmconsole/services');
    });

    test('should preserve query parameters on /services', () => {
      expect(resolveConsoleUrl('/services?namespaces=foo')).toEqual('/ossmconsole/services?namespaces=foo');
    });
  });

  describe('istio route', () => {
    test('should map /istio with single namespace to /ossmconsole/istio preserving query params', () => {
      expect(resolveConsoleUrl('/istio?namespaces=bookinfo')).toEqual('/ossmconsole/istio?namespaces=bookinfo');
    });

    test('should map /istio without namespaces to /ossmconsole/istio', () => {
      expect(resolveConsoleUrl('/istio')).toEqual('/ossmconsole/istio');
    });

    test('should map /istio with multiple namespaces to /ossmconsole/istio preserving query params', () => {
      expect(resolveConsoleUrl('/istio?namespaces=a,b')).toEqual('/ossmconsole/istio?namespaces=a,b');
    });
  });

  describe('tracing route', () => {
    afterEach(() => {
      controllerState.distributedTracingPluginConfig = undefined;
      controllerState.pluginConfig = undefined;
      storeGetState.mockReturnValue({ tracingState: { info: null } });
    });

    test('should return null when tracing plugin is not configured', () => {
      expect(resolveConsoleUrl('/tracing?trace=abc')).toBeNull();
    });

    test('should return observe/traces URL when tracing plugin is configured with observability', () => {
      controllerState.distributedTracingPluginConfig = { extensions: [{}] };
      controllerState.pluginConfig = {
        observability: { instance: 'tempo', namespace: 'tracing', tenant: 'default' }
      };
      expect(resolveConsoleUrl('/tracing?trace=abc123')).toEqual(
        '/observe/traces/abc123?namespace=tracing&name=tempo&tenant=default'
      );
    });

    test('should return trace list URL when no specific trace is requested', () => {
      controllerState.distributedTracingPluginConfig = { extensions: [{}] };
      controllerState.pluginConfig = {
        observability: { instance: 'tempo', namespace: 'tracing', tenant: 'default' }
      };
      expect(resolveConsoleUrl('/tracing')).toEqual(
        '/observe/traces?namespace=tracing&name=tempo&tenant=default&q=%7B%7D&limit=20'
      );
    });

    test('should return trace list URL when trace param is the literal string "undefined"', () => {
      controllerState.distributedTracingPluginConfig = { extensions: [{}] };
      controllerState.pluginConfig = {
        observability: { instance: 'tempo', namespace: 'tracing', tenant: 'default' }
      };
      expect(resolveConsoleUrl('/tracing?trace=undefined')).toEqual(
        '/observe/traces?namespace=tracing&name=tempo&tenant=default&q=%7B%7D&limit=20'
      );
    });

    test('should return null when plugin is configured but no observability data is available', () => {
      controllerState.distributedTracingPluginConfig = { extensions: [{}] };
      controllerState.pluginConfig = {};
      expect(resolveConsoleUrl('/tracing?trace=abc')).toBeNull();
    });

    test('should return null when extensions array is empty', () => {
      controllerState.distributedTracingPluginConfig = { extensions: [] };
      controllerState.pluginConfig = {
        observability: { instance: 'tempo', namespace: 'tracing', tenant: 'default' }
      };
      expect(resolveConsoleUrl('/tracing?trace=abc')).toBeNull();
    });

    test('should resolve tracing URL from store when pluginConfig has no observability', () => {
      controllerState.distributedTracingPluginConfig = { extensions: [{}] };
      controllerState.pluginConfig = {};
      storeGetState.mockReturnValue({
        tracingState: {
          info: {
            internalURL: 'https://tempo-sample-gateway.tempo.svc.cluster.local:8080/api/traces/v1/default'
          }
        }
      });
      expect(resolveConsoleUrl('/tracing?trace=abc123')).toEqual(
        '/observe/traces/abc123?namespace=tempo&name=sample&tenant=default'
      );
    });

    test('should return null and trigger navigation when tracing plugin is not configured but url param is present', () => {
      const result = resolveConsoleUrl('/tracing?url=https%3A%2F%2Fjaeger.example.com');
      expect(result).toBeNull();
    });
  });

  describe('netobserv route', () => {
    afterEach(() => {
      controllerState.netobservPluginConfig = undefined;
    });

    test('should use netflow target when netobserv plugin is configured', () => {
      controllerState.netobservPluginConfig = { extensions: [{}] };
      expect(resolveConsoleUrl('/netobserv/namespaces/bookinfo/workloads/reviews-v1')).toEqual(
        '/k8s/ns/bookinfo/deployments/reviews-v1/netflow'
      );
    });

    test('should fall back to ossmconsole when netobserv plugin is not configured', () => {
      expect(resolveConsoleUrl('/netobserv/namespaces/bookinfo/workloads/reviews-v1')).toEqual(
        '/k8s/ns/bookinfo/deployments/reviews-v1/ossmconsole'
      );
    });

    test('should use ossmconsole suffix for service routes even when netobserv is configured', () => {
      controllerState.netobservPluginConfig = { extensions: [{}] };
      expect(resolveConsoleUrl('/netobserv/namespaces/bookinfo/services/reviews')).toEqual(
        '/k8s/ns/bookinfo/services/reviews/ossmconsole'
      );
    });
  });

  describe('namespaces with istio detail', () => {
    test('should map namespace istio detail through refForKialiIstio', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/istio/networking.istio.io/v1/VirtualService/reviews')).toEqual(
        '/k8s/ns/bookinfo/networking.istio.io~v1~VirtualService/reviews/ossmconsole'
      );
    });

    test('should map security istio detail through refForKialiIstio', () => {
      expect(resolveConsoleUrl('/namespaces/bookinfo/istio/security.istio.io/v1/AuthorizationPolicy/deny-all')).toEqual(
        '/k8s/ns/bookinfo/security.istio.io~v1~AuthorizationPolicy/deny-all/ossmconsole'
      );
    });
  });

  test('should return null for unknown routes', () => {
    expect(resolveConsoleUrl('/unknown')).toBeNull();
  });
});

describe('parseTempoUrl', () => {
  it('url for multi tenant should be correct', () => {
    const url = 'https://tempo-sample-my-instance-gateway.tempo.svc.cluster.local:8080/api/traces/v1/default';
    const parsed = parseTempoUrl(url);
    expect(parsed?.tenant).toEqual('default');
    expect(parsed?.namespace).toEqual('tempo');
    expect(parsed?.instance).toEqual('sample-my-instance');
  });

  it('url for multi tenant not secure should be correct', () => {
    const url = 'http://tempo-sample.tempo.svc.cluster.local:8080/api/traces/v1/default';
    const parsed = parseTempoUrl(url);
    expect(parsed?.tenant).toEqual('default');
    expect(parsed?.namespace).toEqual('tempo');
    expect(parsed?.instance).toEqual('sample');
  });

  it('url for multi tenant url with no tenant should be correct', () => {
    const url = 'https://tempo-sample-my-instance.tempo.svc.cluster.local:8080/api/traces/v1/';
    const parsed = parseTempoUrl(url);
    expect(parsed?.tenant).toBeUndefined();
    expect(parsed?.namespace).toEqual('tempo');
    expect(parsed?.instance).toEqual('sample-my-instance');
  });

  it('url for single tenant and http should be correct', () => {
    const url = 'http://tempo-sample-query-frontend.tempo.svc:3200';
    const parsed = parseTempoUrl(url);
    expect(parsed?.tenant).toBeUndefined();
    expect(parsed?.instance).toEqual('sample');
    expect(parsed?.namespace).toEqual('tempo');
  });

  it('url for single tenant and https should be correct', () => {
    const url = 'https://tempo-sample-query-frontend.tempo.svc:3200';
    const parsed = parseTempoUrl(url);
    expect(parsed?.tenant).toBeUndefined();
    expect(parsed?.namespace).toEqual('tempo');
    expect(parsed?.instance).toEqual('sample');
  });
});
