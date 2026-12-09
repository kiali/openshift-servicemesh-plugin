# Dev Install Guide — End-to-End on CRC

Complete instructions to go from zero to a working Fleet Service Mesh perspective and backend MultiCluster Mesh addon controller (aka "the backend controller" or "the controller") on a local CRC OpenShift cluster. If you have a two-cluster ACM environment, see [DEMO-SETUP-MULTICLUSTER.md](DEMO-SETUP-MULTICLUSTER.md) instead.

> **Quick start:** Only three things are manual — the ACM hub, cert-manager, and the backend controller. Everything else is scripted:
>
> 1. **ACM hub** (step 1) — `./hack/install-acm.sh -c release-2.17 install-acm` from the [kiali server repo](https://github.com/kiali/kiali) (installs ACM with observability), or the lean subscription commands in step 1 for a minimal hub.
> 2. **cert-manager** (step 2) — one `oc apply`. Do this before deploying the backend controller; the controller crash-loops without the cert-manager CRDs.
> 3. **Backend controller** (step 3) — build the image from the [multicluster-mesh-addon](https://github.com/stolostron/multicluster-mesh-addon) repo, push it to the cluster registry, and helm-install it.
> 4. Run [hack/fleet-mesh/setup-demo.sh install](setup-demo.sh) from this repo. It handles the rest: the ManifestWorkReplicaSet feature gate on the ClusterManager, the OSSM operator subscription, the ManagedClusterSet with bindings and Placements (step 5), the cert-manager trust chain (step 6), both MultiClusterMesh CRs (step 7), IstioCNI and the Istio CRs in the derived control plane namespaces (step 7a), and the standalone discovered Istio CR (step 8). On multi-cluster environments the same Istio resources are installed with ACM policies from the hub (see DEMO-SETUP-MULTICLUSTER.md). It also installs cert-manager if it is somehow missing. The script is idempotent — re-running it on an already-configured cluster finishes successfully without changing the intended configuration.
> 5. **Frontend plugin** (step 4) — `make cluster-deploy` from this repo, or — if you have already pushed the kiali server and operator images — `make cluster-push` from this repo followed by `make operator-create ossmconsole-create` from the kiali server repo (`ossmconsole-create` deploys the OSSMC image you pushed with `cluster-push`).
>
> Steps 9-11 (verification, optional Kiali install, optional test app) are not covered by the script.

## Resource Layout

| MCM CR         | MCM Namespace     | CP Namespace                                   | Trust |
| -------------- | ----------------- | ---------------------------------------------- | ----- |
| `secure-mcm`   | `secure-mcm-ns`   | auto-derived (`istio-system-secure-mcm-…`)     | Yes   |
| `unsecure-mcm` | `unsecure-mcm-ns` | auto-derived (`istio-system-unsecure-mcm-…`)   | No    |
| — (standalone) | —                 | `istio-discovered`                             | —     |

The control plane namespace is derived by the controller from the mesh name and namespace (`istio-system-{meshName}-{SHA-256 prefix}`) and reported in each MCM's `status.controlPlaneNamespace`. Read it from there.

When reconciling an MCM CR, the backend controller:

- Creates the control plane namespace (with `topology.istio.io/network` label) via ManifestWork
- Mints per-cluster intermediate CA certificates and distributes `cacerts` secrets (when trust is configured)
- Creates `ManagedServiceAccount` tokens and distributes remote secrets for cross-cluster endpoint discovery

The backend controller does **not** install the OSSM operator (it is a prerequisite — installed via OperatorHub, an OLM subscription, or an OperatorPolicy), and does **not** create Istio CRs, IstioCNI, or east-west gateways. Those are created by the user — directly (this guide), via ACM policies from the hub (the recommended path on multi-cluster environments, see DEMO-SETUP-MULTICLUSTER.md), or via GitOps. The mesh name doubles as the meshID and CA trust domain on every Istio CR in the mesh. The last row is a standalone "discovered" control plane with no MCM association, created manually (step 8).

> **Note:** Istio control planes run in the auto-derived namespaces (for example
> `istio-system-secure-mcm-1a2b3c4d5e`) and in `istio-discovered`. When installing
> Kiali or pointing OSSMC at Kiali, use the secure mesh's control plane namespace —
> read it from `status.controlPlaneNamespace` of `secure-mcm` — because it is the
> trusted mesh control plane and where the mesh-hello test app runs.

## Prerequisites

- [crc](https://crc.dev) binary installed
- A [Red Hat pull secret](https://console.redhat.com/openshift/create/local)
- `oc` installed
- `podman` installed
- `jq` installed
- `make` installed
- `helm` installed
- Node.js `^20.19.0 || >=22.12.0`
- Go toolchain

## 1. Get an OpenShift cluster with ACM

You need an OpenShift cluster with ACM (Advanced Cluster Management) 2.17+ installed. The image registry must be exposed. How you get this is up to you — any method that produces a working ACM hub cluster will work.

One option is the [install-acm.sh](https://github.com/kiali/kiali/blob/master/hack/install-acm.sh) script in the Kiali repo, which automates a full CRC/OpenShift + ACM setup. Its `init-openshift` command depends on other scripts in the same repo, so you need the [kiali server repo](https://github.com/kiali/kiali) cloned locally. All commands below are run from that repo's directory:

```bash
# Start CRC with 12 CPUs, 100GB disk, exposed image registry
./hack/install-acm.sh --crc-pull-secret-file <path-to-your-pull-secret-file> init-openshift

# Install ACM 2.17+ (operator, MultiClusterHub, observability).
# Verify that the hub serves the Placement and ClusterSet API versions used below.
./hack/install-acm.sh -c release-2.17 install-acm
```

This takes 15-20 minutes. It installs the ACM operator, creates a MultiClusterHub, sets up SeaweedFS for metrics storage, and enables observability. It also auto-registers `local-cluster` as a managed cluster (the hub acts as its own spoke).

For a minimal hub without observability (much lighter on memory — nothing below needs it), install ACM directly with an operator subscription. To see the available channels, run `oc get packagemanifest advanced-cluster-management -n openshift-marketplace -o jsonpath='{.status.channels[*].name}'`:

```bash
oc create namespace open-cluster-management
oc apply -f - <<'EOF'
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: open-cluster-management
  namespace: open-cluster-management
spec:
  targetNamespaces:
  - open-cluster-management
EOF
oc apply -f - <<'EOF'
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: acm-operator-subscription
  namespace: open-cluster-management
spec:
  sourceNamespace: openshift-marketplace
  source: redhat-operators
  channel: release-2.17
  installPlanApproval: Automatic
  name: advanced-cluster-management
EOF

# Wait for the MultiClusterHub CRD and the operator pod
until oc get crd multiclusterhubs.operator.open-cluster-management.io &>/dev/null; do sleep 10; done
oc wait pod -l name=multiclusterhub-operator -n open-cluster-management \
  --for=condition=Ready --timeout=300s

oc apply -f - <<'EOF'
apiVersion: operator.open-cluster-management.io/v1
kind: MultiClusterHub
metadata:
  name: multiclusterhub
  namespace: open-cluster-management
spec: {}
EOF

# Takes ~5 minutes
until [ "$(oc get mch multiclusterhub -n open-cluster-management -o jsonpath='{.status.phase}')" = "Running" ]; do
  sleep 15
done
```

Regardless of how you set up your cluster, verify ACM is ready before proceeding:

```bash
oc get mch multiclusterhub -n open-cluster-management -o jsonpath='{.status.phase}'
# Should output: Running

oc get managedcluster local-cluster
# Should show local-cluster as available
```

If you plan to run `setup-demo.sh` (or the quick start above), skip this — the script enables the gate automatically. For a fully manual install, enable the ManifestWorkReplicaSet feature gate on the hub's ClusterManager yourself. The backend controller distributes Istio remote discovery secrets through ManifestWorkReplicaSets; without this gate those objects are created but never processed, so remote secrets are silently not distributed.

```bash
oc patch clustermanager cluster-manager --type=merge \
  -p '{"spec":{"workConfiguration":{"featureGates":[{"feature":"ManifestWorkReplicaSet","mode":"Enable"}]}}}'

# The gate deploys the hub work controller that processes ManifestWorkReplicaSets.
oc rollout status deployment/cluster-manager-work-controller \
  -n open-cluster-management-hub --timeout=300s
```

## 2. Install cert-manager

Required by the backend controller for trust distribution, and a hard startup
prerequisite: at startup the controller checks for the cert-manager `Certificate`
CRD on the hub (and for ACM's `ManagedServiceAccount` CRD, which ACM 2.17+
already provides) and exits fatally — CrashLoopBackOff — if cert-manager is not
installed. Install it before deploying the controller in the next step.

```bash
oc apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.20.2/cert-manager.yaml
oc rollout status deployment/cert-manager -n cert-manager --timeout=120s
oc rollout status deployment/cert-manager-webhook -n cert-manager --timeout=120s
```

## 3. Build and deploy the backend controller

The backend controller is deployed via Helm. We build the image, push it to the OpenShift internal registry, then use `helm upgrade --install` to deploy.

Before running this, make sure your current working directory is the location of your local multicluster-mesh-addon repo: `cd <multicluster-mesh-addon-repo>`:

```bash
# Ensure the image registry external route is exposed
if ! oc get image.config.openshift.io/cluster \
  -o jsonpath='{.status.externalRegistryHostnames[0]}' 2>/dev/null | grep -q '.'; then
  echo "Exposing image registry external route..."
  oc patch configs.imageregistry.operator.openshift.io/cluster --type merge \
    -p '{"spec":{"defaultRoute":true}}'
  echo "Waiting for external route to become available..."
  until oc get image.config.openshift.io/cluster \
    -o jsonpath='{.status.externalRegistryHostnames[0]}' 2>/dev/null | grep -q '.'; do
    sleep 5
  done
fi

REGISTRY=$(oc get image.config.openshift.io/cluster \
  -o jsonpath='{.status.externalRegistryHostnames[0]}')
INTERNAL_REGISTRY=image-registry.openshift-image-registry.svc:5000
BACKEND_NAMESPACE=multicluster-mesh-system
BACKEND_IMAGE_NAME=multicluster-mesh-addon
BACKEND_IMAGE_TAG=dev

# Login to the OpenShift image registry
podman login --tls-verify=false \
  -u $(oc whoami | tr -d ':') \
  -p $(oc whoami -t) \
  ${REGISTRY}

# Create the controller namespace if it doesn't exist (required before pushing to the internal registry)
oc create namespace ${BACKEND_NAMESPACE} --dry-run=client -o yaml | oc apply -f -

# Build and push the controller image
make images IMG=${REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}
podman push --tls-verify=false ${REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}

# Deploy the controller using Helm with the internal registry image
helm upgrade --install ${BACKEND_IMAGE_NAME} chart/ \
  --create-namespace \
  --namespace ${BACKEND_NAMESPACE} \
  --set image.repository=${INTERNAL_REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME} \
  --set image.tag=${BACKEND_IMAGE_TAG} \
  --wait --timeout 180s

# Apply the MCM CRD but only if you are upgrading an already existing install.
# Helm auto-applies CRDs on the first install but skips them on upgrade.
#
# oc apply -f chart/crds/mesh.open-cluster-management.io_multiclustermeshes.yaml

# Restart the controller to ensure it picks up the new image
# (required because the image tag "dev" doesn't change between rebuilds)
oc rollout restart deployment/multicluster-mesh-controller \
  -n ${BACKEND_NAMESPACE}
oc rollout status deployment/multicluster-mesh-controller \
  -n ${BACKEND_NAMESPACE} --timeout=120s
```

## 4. Build and deploy the frontend ConsolePlugin

The Fleet Service Mesh perspective is part of the OSSMC ConsolePlugin
(`ossmconsole`). Choose one of the install options below.

### Option A — Direct deploy (best for plugin-only development)

Build and deploy from the
[openshift-servicemesh-plugin](https://github.com/kiali/openshift-servicemesh-plugin) repo.
This skips the Kiali operator and applies the plugin manifest directly — fastest for
iterating on fleet-mesh UI code.

```bash
cd <openshift-servicemesh-plugin-repo>
make cluster-deploy
```

This builds the container image, pushes it to the OpenShift internal registry under the
`ossmconsole` namespace, applies the plugin manifest, and waits for the rollout to
complete. The image is pushed into the same namespace where the plugin pod runs, so
OpenShift automatically grants pull access without needing additional image pull secrets.

To push a rebuilt image without re-applying the manifest:

```bash
make cluster-push restart-plugin
```

### Option B — Kiali operator (production-like)

Use this when you need to test operator reconciliation — the same path production
OpenShift systems use to install OSSMC. The operator reads an `OSSMConsole` CR and
creates the plugin Deployment and ConsolePlugin resource.

**Additional prerequisites:**

- [kiali server repo](https://github.com/kiali/kiali) cloned locally, with the
[kiali-operator](https://github.com/kiali/kiali-operator) repo checked out as a
sibling directory (the server repo's `operator` symlink points to it)
- [helm-charts](https://github.com/kiali/helm-charts) repo as a sibling of
`kiali-operator` (used automatically by the Makefile)
- `envsubst` available (`gettext` package on Fedora/RHEL)

Push the plugin image first, then install the operator and create the CR. All `make` commands below run from the kiali server repo unless noted. Use `DORP=podman` if you are not using Docker.

```bash
# 1. Build and push the OSSMC plugin image to the cluster registry.
cd <openshift-servicemesh-plugin-repo>
make cluster-push

# 2. Build and push the Kiali server and operator images, then deploy the operator.
#    operator-create installs only the operator — not a Kiali server instance.
cd <kiali-server-repo>
make cluster-push operator-create

# 3. Create an OSSMConsole CR so the operator installs OSSMC from your dev image.
#    OSSMCONSOLE_CR_AUTO_DISCOVER=true (the default) tells the operator to find Kiali
#    via its OpenShift Route once you install it in step 10.
make ossmconsole-create
```

If you install Kiali in step 10 and the Service Mesh perspective does not activate,
re-run `make ossmconsole-create` so the operator re-discovers the Kiali route in the Kiali namespace:

The `ossmconsole-create` target applies `operator/deploy/ossmconsole/ossmconsole_cr_dev.yaml` with your locally pushed image reference and creates the pull secret the operator needs.

Verify:

```bash
oc get ossmconsole -n ossmconsole
oc get consoleplugin ossmconsole
oc rollout status deployment/ossmconsole -n ossmconsole --timeout=120s
```

To push a rebuilt plugin image after code changes:

```bash
cd <openshift-servicemesh-plugin-repo>
make cluster-push restart-plugin
```

To push a rebuilt operator image:

```bash
cd <kiali-server-repo>
make cluster-push-operator operator-reload-image
```

> **Note:** `operator-create` runs `operator-delete` first, removing any existing
> Kiali operator, OSSMConsole CR, and Kiali CR on the cluster. Do not use it on a
> cluster where you need to preserve an existing operator install.

## 4a. Tech preview gate

Fleet Service Mesh and Istios and Kialis list pages are an **unsupported tech preview** — off by default in
production. They are gated behind a single opt-in field on the `OSSMConsole` CR:

```yaml
spec:
  internal:
    techPreview: true   # enables both Fleet Service Mesh AND Istios and Kialis list pages; omit or false disables both
```

The dev artifacts used by both install options in step 4 already set this to `true`, so no
extra action is needed for a typical dev loop:

- **Option A** (`make cluster-deploy`) embeds `internal.techPreview: true` directly in
  [`plugin/manifest.yaml`](../../plugin/manifest.yaml)'s `plugin-conf` ConfigMap.
- **Option B** (`make ossmconsole-create`) applies
  [`operator/deploy/ossmconsole/ossmconsole_cr_dev.yaml`](https://github.com/kiali/kiali-operator/blob/master/deploy/ossmconsole/ossmconsole_cr_dev.yaml),
  which sets `spec.internal.techPreview: true`.

If you installed OSSMC another way (e.g. a hand-applied CR, or a cluster you don't want to
recreate), enable it manually:

```bash
oc patch ossmconsole ossmconsole -n ossmconsole --type=merge \
  -p '{"spec":{"internal":{"techPreview":true}}}'
```

After applying, the operator updates the `plugin-conf` ConfigMap and restarts the OSSMC pod.
Console itself can take up to ~15s longer to pick up the newly-enabled flag-gated nav items and
routes (a known Console core polling delay, not specific to this plugin — see
[openshift/console#16922](https://github.com/openshift/console/issues/16922)).

> If you also plan to serve Istios and Kialis list pages links on a spoke cluster (see
> [DEMO-SETUP-MULTICLUSTER.md](DEMO-SETUP-MULTICLUSTER.md)), each cluster needs its own
> `OSSMConsole` CR with `internal.techPreview: true` — enabling it on the hub has no effect on
> spokes.

## 5. Set up infrastructure

Create the cluster-scoped ManagedClusterSet, assign `local-cluster` to it, and create the two hub namespaces. A Placement is namespace-scoped, so each MCM namespace needs its **own** ManagedClusterSetBinding and Placement even though both use the same ClusterSet. The add-on reads `spec.placementRef.name` in the MCM's namespace; it does not create these ACM resources.

```bash
# Create a ManagedClusterSet and assign local-cluster to it
oc apply -f - <<'EOF'
apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSet
metadata:
  name: demo-cluster-set
EOF

oc label managedcluster local-cluster \
  cluster.open-cluster-management.io/clusterset=demo-cluster-set --overwrite

# Create MCM namespaces
oc create namespace secure-mcm-ns
oc create namespace unsecure-mcm-ns

# Bind the ClusterSet and create a Placement in each MCM namespace.
oc apply -f - <<'EOF'
apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSetBinding
metadata:
  name: demo-cluster-set
  namespace: secure-mcm-ns
spec:
  clusterSet: demo-cluster-set
---
apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
metadata:
  name: secure-demo-placement
  namespace: secure-mcm-ns
spec:
  clusterSets:
  - demo-cluster-set
  # Tolerate the OCM health taints so a temporary cluster outage does not evict
  # the cluster from the decisions (the mesh addon would treat that as
  # membership removal). See stolostron/multicluster-mesh-addon#291.
  tolerations:
  - key: cluster.open-cluster-management.io/unreachable
    operator: Exists
  - key: cluster.open-cluster-management.io/unavailable
    operator: Exists
---
apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSetBinding
metadata:
  name: demo-cluster-set
  namespace: unsecure-mcm-ns
spec:
  clusterSet: demo-cluster-set
---
apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
metadata:
  name: unsecure-demo-placement
  namespace: unsecure-mcm-ns
spec:
  clusterSets:
  - demo-cluster-set
  # Tolerate the OCM health taints so a temporary cluster outage does not evict
  # the cluster from the decisions (the mesh addon would treat that as
  # membership removal). See stolostron/multicluster-mesh-addon#291.
  tolerations:
  - key: cluster.open-cluster-management.io/unreachable
    operator: Exists
  - key: cluster.open-cluster-management.io/unavailable
    operator: Exists
EOF

for ns in secure-mcm-ns unsecure-mcm-ns; do
  placement="${ns%-mcm-ns}-demo-placement"
  oc wait managedclustersetbinding/demo-cluster-set -n "$ns" \
    --for=condition=Bound --timeout=120s
  oc get placement "$placement" -n "$ns" -o yaml
  oc get placementdecision -n "$ns" \
    -l cluster.open-cluster-management.io/placement="$placement" -o yaml
done
```

Wait until each Placement reports `status.numberOfSelectedClusters: 1` and its generated PlacementDecision selects `local-cluster`. ACM creates PlacementDecisions; do not create a PlacementDecision or a policy `PlacementBinding` for the MCM. A Placement selects from the ClusterSets **bound to its namespace**. The explicit `clusterSets` list above limits each demo Placement to `demo-cluster-set`.

## 6. Set up the trust chain

Deploy a cert-manager trust chain in the secure mesh's namespace. This
establishes the root CA that the controller will use to mint per-cluster
intermediate certificates for mTLS.

```bash
oc apply -n secure-mcm-ns -f - <<'EOF'
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: mesh-selfsigned-issuer
spec:
  selfSigned: {}
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: mesh-root-ca
spec:
  isCA: true
  commonName: Mesh Root CA
  secretName: mesh-root-ca-secret
  duration: 87600h
  renewBefore: 720h
  privateKey:
    algorithm: ECDSA
    size: 256
  issuerRef:
    name: mesh-selfsigned-issuer
    kind: Issuer
    group: cert-manager.io
---
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: mesh-root-ca
spec:
  ca:
    secretName: mesh-root-ca-secret
EOF

# Wait for the root CA to be ready
oc wait certificate mesh-root-ca -n secure-mcm-ns --for=condition=Ready --timeout=60s
```

## 7. Create meshes

The OSSM operator is a prerequisite. Install it once per cluster via an OLM subscription (or through OperatorHub / an OperatorPolicy if you prefer):

```bash
oc apply -f - <<'EOF'
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: servicemesh-operator3
  namespace: openshift-operators
spec:
  channel: stable
  name: servicemeshoperator3
  source: redhat-operators
  sourceNamespace: openshift-marketplace
  installPlanApproval: Automatic
EOF

# Wait for the operator's CSV to reach Succeeded
until oc get csv -n openshift-operators 2>/dev/null | grep -q servicemeshoperator3; do
  echo "Waiting for OSSM operator CSV..."
  sleep 10
done
```

After the operator is installed and both Placements select `local-cluster`, create both MultiClusterMesh CRs. The controller will create the auto-derived control plane
namespace on `local-cluster`. It will also distribute
`cacerts` trust certificates for `secure-mcm`.

After `Ready=True`, proceed to step 7a to create Istio CRs manually.

```bash
# secure-mcm: mesh with trust enabled
oc apply -f - <<'EOF'
apiVersion: mesh.open-cluster-management.io/v1alpha1
kind: MultiClusterMesh
metadata:
  name: secure-mcm
  namespace: secure-mcm-ns
spec:
  placementRef:
    name: secure-demo-placement
  security:
    trust:
      certManager:
        issuerRef:
          name: mesh-root-ca
EOF

# unsecure-mcm: mesh without trust
oc apply -f - <<'EOF'
apiVersion: mesh.open-cluster-management.io/v1alpha1
kind: MultiClusterMesh
metadata:
  name: unsecure-mcm
  namespace: unsecure-mcm-ns
spec:
  placementRef:
    name: unsecure-demo-placement
EOF
```

Monitor the controller's progress:

```bash
# Watch TrustDistributed condition per cluster
oc get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.clusterStatus}' | jq .
oc get multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  -o jsonpath='{.status.clusterStatus}' | jq .

# Read the derived control plane namespaces (needed for the Istio CRs in step 7a)
oc get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}'
oc get multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}'

# Check ManifestWorks created by the controller
oc get manifestwork -n local-cluster | grep multicluster-mesh
```

`MultiClusterMesh Ready=True` means the selected clusters have been reconciled — including cacerts trust distribution for `secure-mcm`. Check Istio conditions separately. If reconciliation reports `PlacementNotFound` or `NoClustersSelected`, inspect the Placement and Binding in the **same namespace** as that MCM, then inspect all PlacementDecisions with the Placement label. Check the ManagedCluster's `cluster.open-cluster-management.io/clusterset` label and any Placement predicates; ordinary labels do not assign a cluster to a ClusterSet.

## 7a. Create IstioCNI and Istio CRs

The controller creates the auto-derived control plane namespace, but does
**not** create Istio CRs, IstioCNI, or east-west gateways — you configure the mesh
control plane yourself. On this single-cluster CRC setup the direct path is simplest;
a two-cluster environment should use the ACM-policy path instead (see
[DEMO-SETUP-MULTICLUSTER.md](DEMO-SETUP-MULTICLUSTER.md#6-configure-istio-with-acm-policies-recommended)
and the [addon user guide][addon-user-guide] — policies apply the same CRs from the hub
with hub templates resolving the per-cluster values, plus the east-west gateways the
multi-network topology needs).

Three values contracts to get right, whichever path you use:

- **The mesh name is both the `meshID` and the CA trust domain** — the addon derives the
  trust domain from the `MultiClusterMesh` name, so the Istio CR must set
  `values.global.meshID` and `values.meshConfig.trustDomain` to the mesh name
  (`secure-mcm` / `unsecure-mcm`), not the namespace-name pair.
- `namespace` = `status.controlPlaneNamespace` from the mesh, `multiCluster.clusterName`
  = the ManagedCluster name, `network` = the cluster's `topology.istio.io/network` label
  (defaults to the cluster name).
- **Scope each istiod with `values.meshConfig.discoverySelectors`** — this demo runs
  several independent meshes (with different CAs) on one cluster, and each istiod
  otherwise writes its root certificate into the `istio-ca-root-cert` ConfigMap of
  *every* namespace. The istiods then endlessly overwrite each other's ConfigMaps, and
  a pod whose sidecar mounts the ConfigMap while a foreign root is in it stays stuck in
  `Init` with `x509: certificate signed by unknown authority` errors. Give each mesh a
  disjoint set: its control plane namespace plus every namespace its workloads run in
  (e.g. `secure-mcm-testapp` for mesh-hello). `setup-demo.sh` sets these automatically;
  add them by hand if you create the Istio CRs yourself.

```bash
# Create the cluster-wide IstioCNI (required before any Istio CR will become Ready)
oc create namespace istio-cni --dry-run=client -o yaml | oc apply -f -

oc apply -f - <<'EOF'
apiVersion: sailoperator.io/v1
kind: IstioCNI
metadata:
  name: default
spec:
  version: v1.30.1
  namespace: istio-cni
EOF

# Wait for IstioCNI to be reconciled
echo "Waiting for IstioCNI to be ready..."
oc wait istiocni/default --for=condition=Ready --timeout=120s 2>/dev/null || \
  echo "IstioCNI not yet fully ready (may still be reconciling); proceeding with Istio CRs."

# Read the derived control plane namespaces reported by the controller
SECURE_CP_NS=$(oc get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}')
UNSECURE_CP_NS=$(oc get multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}')

# Create Istio CR for secure-mcm
oc apply -f - <<EOF
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: secure-cp
spec:
  namespace: ${SECURE_CP_NS}
  values:
    meshConfig:
      trustDomain: secure-mcm
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - ${SECURE_CP_NS}
          - secure-mcm-testapp # every namespace this mesh's workloads run in
    global:
      meshID: secure-mcm
      multiCluster:
        clusterName: local-cluster
      network: local-cluster
EOF

# Create Istio CR for unsecure-mcm
oc apply -f - <<EOF
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: unsecure-cp
spec:
  namespace: ${UNSECURE_CP_NS}
  values:
    meshConfig:
      trustDomain: unsecure-mcm
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - ${UNSECURE_CP_NS}
          - unsecure-mcm-testapp
    global:
      meshID: unsecure-mcm
      multiCluster:
        clusterName: local-cluster
      network: local-cluster
EOF
```

## 8. (Optional) Create a standalone discovered Istio CR

The Control Planes page discovers all `Istio` CRs across managed clusters via
ACM Search — including ones not managed by any MultiClusterMesh. These appear
as "discovered" control planes in the UI.

```bash
# Create a standalone Istio CR not associated with any MCM
oc create namespace istio-discovered --dry-run=client -o yaml | oc apply -f -

oc apply -f - <<'EOF'
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: discovered-standalone
spec:
  namespace: istio-discovered
  values:
    meshConfig:
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - istio-discovered
    global:
      meshID: standalone-mesh
      multiCluster:
        clusterName: local-cluster
      network: network-standalone
EOF

# Verify all Istio CRs (2 manually-created MCM CRs + 1 standalone discovered)
oc get istios --all-namespaces
```

The **Control Planes** page in the Fleet Service Mesh perspective polls ACM Search
every 30 seconds. After the search collector indexes the Istio CRs (typically
within 1-2 minutes), they will appear in the table.

## 9. Verify

1. Open the CRC console: `oc whoami --show-console`
2. Log in as a user with kubeadmin permissions
3. Click the perspective switcher (top-left dropdown)
4. Select **Fleet Service Mesh**
5. The **Overview** page should appear with donut charts for Meshes and Control Planes health
6. Click **Meshes** in the left nav — the table should show `secure-mcm` and `unsecure-mcm` with their statuses
7. Click a mesh to see per-cluster trust status — the Trust Status card shows `TrustDistributed`
   per cluster for `secure-mcm` and reports trust as not configured for `unsecure-mcm`
8. Click **Control Planes** in the left nav — it shows all Istio CRs (managed + discovered)

## 10. (Optional) Install Kiali server for OSSMC/Service Mesh perspective

If you want to test the OSSMC/Service Mesh perspective (the Kiali UI integration),
install a Kiali server. **Complete steps 7-8 first** so the control plane namespaces
exist.

Once Kiali is running, the OSSMC plugin will detect it, and the **Service Mesh** nav section in the Core Platform (admin) perspective will become functional.

Deploy the Kiali **server** into the secure mesh's control plane namespace (or another
control plane namespace from the Resource Layout table). Set `KIALI_NAMESPACE` to the
deployment namespace you choose:
```bash
export KIALI_NAMESPACE=$(oc get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}')
```

Two Makefile variables are involved:

- `NAMESPACE` — where the Kiali server runs (`spec.deployment.namespace` in the CR).
  Pass `NAMESPACE=${KIALI_NAMESPACE}` for `kiali-create` and `kiali-reload-image`.
- `OPERATOR_INSTALL_KIALI_CR_NAMESPACE` — where the `Kiali` CR is stored (defaults to
  `kiali-operator`). This is used by `kiali-create` and `kiali-delete`; using the default is acceptable.

### Option A — Helm (no operator required)

Install directly from the [kiali/helm-charts](https://github.com/kiali/helm-charts) repo.
Use this if you deployed OSSMC via step 4 Option A and do not have the Kiali operator
on the cluster.

**Prerequisites:** helm-charts repo cloned locally with charts built (`make build-helm-charts`).

```bash
cd <kiali-helm-charts-repo>

# Build the charts (if not already done)
make build-helm-charts

# Deploy into an existing control plane namespace (created in step 7).
helm install kiali-server _output/charts/kiali-server \
  --namespace ${KIALI_NAMESPACE}

# Wait for the Kiali pod to be ready
oc rollout status deployment/kiali -n ${KIALI_NAMESPACE} --timeout=120s

# Verify the route was created
oc get route kiali -n ${KIALI_NAMESPACE}
```

To remove:

```bash
helm uninstall kiali-server --namespace ${KIALI_NAMESPACE}
```

### Option B — Kiali operator (requires step 4 Option B)

If you already installed the Kiali operator in step 4, create a `Kiali` CR so the
operator deploys the server from your locally built image.

```bash
cd <kiali-server-repo>

# NAMESPACE sets spec.deployment.namespace in the Kiali CR (defaults to istio-system).
# The CR itself is applied to OPERATOR_INSTALL_KIALI_CR_NAMESPACE (default: kiali-operator).
make NAMESPACE=${KIALI_NAMESPACE} cluster-push-kiali kiali-create
```

The `kiali-create` target applies `operator/deploy/kiali/kiali_cr_dev.yaml` with your
locally pushed image reference. Ensure `KIALI_NAMESPACE` is exported (see above).

Verify the server in the deployment namespace and the CR in the operator namespace:

```bash
oc get kiali kiali -n kiali-operator
oc rollout status deployment/kiali -n ${KIALI_NAMESPACE} --timeout=120s
oc get route kiali -n ${KIALI_NAMESPACE}
```

To push a rebuilt server image after code changes:

```bash
make NAMESPACE=${KIALI_NAMESPACE} cluster-push-kiali kiali-reload-image
```

To remove (deletes the Kiali CR; the operator uninstalls the server. Leaves the
Kiali operator and OSSMC in place):

```bash
make kiali-delete
```

`kiali-delete` removes the CR from `OPERATOR_INSTALL_KIALI_CR_NAMESPACE` (default
`kiali-operator`). Override only if you used a non-default value at install time:

## 11. (Optional) Deploy the mesh-hello test application

Deploy a browser-accessible test app that shows cluster identity, cross-cluster
connectivity, and mTLS status:

```bash
cd <openshift-servicemesh-plugin-repo>

# Deploy into the secure-mcm mesh (with trust — shows mTLS details)
hack/fleet-mesh/deploy-mesh-hello.sh -m secure-mcm -n secure-mcm-ns install
```

The script creates a `secure-mcm-testapp` namespace with Istio sidecar injection,
deploys the frontend and backend, and prints a URL you can open in your browser
(e.g. `http://mesh-hello-secure-mcm-secure-mcm-testapp.apps-crc.testing/` on CRC).
The page auto-refreshes every 10 seconds showing the frontend's identity,
the backend's cross-cluster response, and mTLS certificate details.

To remove:

```bash
hack/fleet-mesh/deploy-mesh-hello.sh -m secure-mcm -n secure-mcm-ns uninstall
```

## Frontend Development

### Fast iteration (local webpack)

For day-to-day fleet-mesh UI work, run the plugin locally with webpack and a local
OpenShift Console bridge. All commands run from the
[openshift-servicemesh-plugin](https://github.com/kiali/openshift-servicemesh-plugin) repo.

**Prerequisites:** `oc login`, ACM and backend controller deployed on the cluster, Node.js `^20.19.0 || >=22.12.0`, `podman` or `docker`.

```bash
cd <openshift-servicemesh-plugin-repo>
make prepare-dev-env   # one-time, or after package.json changes
```

Run in **two terminals**:

```bash
# Terminal 1 — webpack dev server on localhost:9001 (OSSMC + fleet-mesh plugin)
make start

# Terminal 2 — local OpenShift Console on localhost:9000
make start-console
```

`start-console` automatically port-forwards the in-cluster ACM and MCE
console plugins (ports 9002 and 9003) so Fleet Management perspective and cross-plugin
links work. Port-forwards are stopped when you exit (Ctrl+C). Set
`LOAD_ACM_PLUGINS=false` to skip ACM/MCE if you do not need Fleet Management links.
Set `KIALI_URL=<url>` to also proxy the Kiali backend for the OSSMC/Service Mesh side.

Open [http://localhost:9000](http://localhost:9000) and switch to the **Fleet Service Mesh** perspective. After
editing source files, wait for webpack to rebuild and refresh the browser.

### Cluster deploy (production-like)

For production-like testing (nginx/TLS packaging, in-cluster ConsolePlugin), use either
step 4 install option:

```bash
# Option A — direct deploy (from openshift-servicemesh-plugin repo)
cd <openshift-servicemesh-plugin-repo>
make cluster-deploy

# Option B — via Kiali operator (see step 4 Option B for full prerequisites)
cd <openshift-servicemesh-plugin-repo>
make cluster-push

cd <kiali-server-repo>
make cluster-push operator-create ossmconsole-create
```

## Backend Development

After modifying backend Go code, rebuild the image, push it to the cluster registry, update the CRD if it changed, and restart the controller:

```bash
cd <multicluster-mesh-addon-repo>

REGISTRY=$(oc get image.config.openshift.io/cluster \
  -o jsonpath='{.status.externalRegistryHostnames[0]}')
BACKEND_NAMESPACE=multicluster-mesh-system
BACKEND_IMAGE_NAME=multicluster-mesh-addon
BACKEND_IMAGE_TAG=dev

make images IMG=${REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}
podman push --tls-verify=false \
  ${REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}

# Update the CRD if types.go changed (Helm does not update CRDs on upgrade)
oc apply -f chart/crds/mesh.open-cluster-management.io_multiclustermeshes.yaml

oc rollout restart deployment/multicluster-mesh-controller \
  -n ${BACKEND_NAMESPACE}
oc rollout status deployment/multicluster-mesh-controller \
  -n ${BACKEND_NAMESPACE} --timeout=120s
```

## Teardown

To fully tear down everything (including items installed in steps 1-4, 10, 11):

```bash
cd <openshift-servicemesh-plugin-repo>

# Must match the KIALI_NAMESPACE used in step 10
export KIALI_NAMESPACE=$(oc get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}')

# Remove the test app (step 11) — skip if you never deployed it
hack/fleet-mesh/deploy-mesh-hello.sh -m secure-mcm -n secure-mcm-ns uninstall

# Remove Kiali server (step 10) — skip if you never installed it
# Option A (Helm):
helm uninstall kiali-server --namespace ${KIALI_NAMESPACE}
# Option B (operator):
# cd <kiali-server-repo> && make kiali-delete

# Remove all demo resources (steps 2, 5-8): cert-manager, infrastructure, trust,
# RBAC, MCMs, IstioCNI, Istio CRs, standalone discovered CR
# Pass --context to aim the script at a specific context; without it the current
# oc context is used. The context actually used is printed before it runs.
hack/fleet-mesh/setup-demo.sh --context crc-admin uninstall

# Remove the frontend plugin (step 4)
# Option A (direct deploy):
make undeploy-plugin
# Option B (Kiali operator):
# cd <kiali-server-repo> && make operator-delete

# Remove the backend controller (step 3)
helm uninstall multicluster-mesh-addon -n multicluster-mesh-system
oc delete namespace multicluster-mesh-system --ignore-not-found

# Remove the OSSM operator (subscription, installplan, CSV) and the CRDs OLM
# does not auto-delete. Newer script versions remove these themselves, but the
# commands are kept here for completeness.
oc delete subscriptions.operators.coreos.com servicemesh-operator3 \
  -n openshift-operators --ignore-not-found
oc delete installplans.operators.coreos.com -n openshift-operators --ignore-not-found
oc get csv -n openshift-operators -o name | grep servicemeshoperator3 \
  | xargs oc delete --ignore-not-found
oc get crd -o name | grep -E 'sailoperator|istio' | xargs oc delete --ignore-not-found
```

[addon-user-guide]: https://github.com/stolostron/multicluster-mesh-addon/blob/main/docs/user-guide.md
