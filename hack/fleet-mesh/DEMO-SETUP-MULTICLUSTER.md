# Multi-Cluster Demo Environment Setup

> **Quick start:** Log in to hub and spoke OpenShift clusters (`oc login` on both; rename contexts to `my-hub` / `my-spoke` if needed). With repos cloned, run [`hack/fleet-mesh/setup-demo-multicluster.sh install`](setup-demo-multicluster.sh) to automate this guide. By default (`--manage-acm-install true`) the script installs ACM on the hub if not already present; pass `--manage-acm-install false` if ACM is already running. The default install also deploys the secure-mesh Kiali and the OSSMC ConsolePlugin (see [section 6a](#6a-kiali-for-the-secure-mesh-spoke-home--hub-remote-acm-distributed)); pass `--install-kiali false` or `--install-ossmc none` to skip them. Use `--install-mesh-hello true` and `--enable-observability true` for the other optional install-time components (uninstall always removes Kiali, OSSMC, mesh-hello, and mesh observability).
>
> ```bash
> # Greenfield hub (script installs ACM if needed)
> ./hack/fleet-mesh/setup-demo-multicluster.sh \
>   --context-hub my-hub --context-spoke my-spoke \
>   --kiali-repo /path/to/kiali \
>   --mesh-addon-repo /path/to/multicluster-mesh-addon \
>   install
>
> # Existing ACM hub — do not install or remove ACM
> ./hack/fleet-mesh/setup-demo-multicluster.sh --manage-acm-install false install
>
> # Hub Fleet UI (OSSMC ConsolePlugin)
> ./hack/fleet-mesh/setup-demo-multicluster.sh --install-ossmc hub install
>
> # Resource-limited clusters — trim MCM istiod requests (512Mi, 1 replica, no HPA)
> ./hack/fleet-mesh/setup-demo-multicluster.sh -rr true install
>
> # Full teardown (removes ACM when --manage-acm-install true, the default)
> ./hack/fleet-mesh/setup-demo-multicluster.sh uninstall
>
> # Teardown demo only, leave ACM in place
> ./hack/fleet-mesh/setup-demo-multicluster.sh --manage-acm-install false uninstall
> ```

Instructions for setting up a 6-control-plane demo environment across two OpenShift clusters.
Refer to [DEV-INSTALL.md](DEV-INSTALL.md) for general guidance on managing a dev install.
If you only have a single CRC cluster, see [DEV-INSTALL.md](DEV-INSTALL.md) instead.

This guide targets a real two-cluster ACM environment with a hub (`my-hub` context) and
a spoke (`my-spoke` context). The hub auto-registers itself as `local-cluster`, giving
two managed clusters in total. All MCM meshes span both clusters; standalone "discovered"
Istio CRs are split across clusters to show the cross-cluster discovery story.

> **Note:** This guide covers the multicluster mesh demo — backend controller, mesh
> resources, the secure-mesh Kiali (section 6a), and the OSSMC ConsolePlugin for the
> Fleet Service Mesh UI. For a single-cluster dev install of Kiali (dev server/operator
> images), see [DEV-INSTALL.md](DEV-INSTALL.md).

When MCM CRs are created, the controller automatically does the following on each
managed cluster:

1. Creates the control plane namespace (auto-derived and reported in `status.controlPlaneNamespace`, with `topology.istio.io/network` label) via ManifestWork
2. Mints per-cluster intermediate CA certificates and distributes `cacerts` secrets (only when `spec.security.trust.certManager.issuerRef` is configured)
3. Creates `ManagedServiceAccount` tokens and distributes remote secrets for cross-cluster endpoint discovery

The OSSM operator is a prerequisite installed separately from the controller (for
example via an OLM subscription or OperatorPolicy). The setup script installs it on
both clusters.

The controller reads a Placement in each MCM's hub namespace. ACM requires a ManagedClusterSetBinding in that namespace before the Placement can select from a ClusterSet. The controller does not create either resource; this guide creates them explicitly. ACM creates the PlacementDecision results. A policy `PlacementBinding` is not needed for a MultiClusterMesh because its `spec.placementRef` is the consumer link.

The controller does **not** create Istio CRs, IstioCNI, east-west gateways, or RBAC
resources. After the operator is installed, you create those yourself — recommended via
ACM policies from the hub, or directly / via GitOps on each cluster. See section 6
below.

## Resource Layout

| MCM CR         | MCM Namespace     | CP Namespace                                 | Trust | Clusters                |
| -------------- | ----------------- | -------------------------------------------- | ----- | ----------------------- |
| `unsecure-mcm` | `unsecure-mcm-ns` | auto-derived (`istio-system-unsecure-mcm-…`) | No    | local-cluster, my-spoke |
| `secure-mcm`   | `secure-mcm-ns`   | auto-derived (`istio-system-secure-mcm-…`)   | Yes   | local-cluster, my-spoke |

The control plane namespace is derived by the controller from the mesh name and
namespace and reported in each MCM's `status.controlPlaneNamespace`; it is not
configurable. The controller creates it on each cluster via ManifestWork.
Istio CRs, IstioCNI, and east-west gateways are not created by the controller: the user
installs them (section 6, recommended via ACM policies from the hub) in each cluster's
control plane namespace after the operator is installed. The mesh name doubles as the
`meshID` and the CA trust domain on every Istio CR in the mesh.

The standalone "discovered" Istio CRs in section 7 have no MCM association and are
created manually, each on a different cluster.

### ManifestWorks created per cluster

The backend controller creates ManifestWorks in each managed cluster's namespace on the
hub. These instruct the OCM work agent on each spoke to apply the contained resources
locally. The controller owns these ManifestWorks and deletes them automatically when the
corresponding MCM CR is removed.

| ManifestWork                          | Created by            | Per-mesh?                 |
| ------------------------------------- | --------------------- | ------------------------- |
| `multicluster-mesh-cp-ns-{namespace}` | Each MCM              | Yes                       |
| `multicluster-mesh-cacerts`           | MCM with trust config | Yes                       |

## Prerequisites

### Required tools

- `oc` CLI installed and available in PATH
- `podman` installed
- `jq` installed
- `make` installed
- `helm` installed
- Go toolchain
- Node.js `^20.19.0 || >=22.12.0`

### Required cluster state

You need two OpenShift clusters with kubeconfig contexts named `my-hub` and `my-spoke`.

**Hub cluster with ACM:** Follow [DEV-INSTALL.md — Step 1](DEV-INSTALL.md#1-get-an-openshift-cluster-with-acm)
to set up the hub with ACM. ACM auto-registers the hub as `local-cluster`.

Enable the ManifestWorkReplicaSet feature gate on the hub's ClusterManager (the backend
controller distributes Istio remote discovery secrets through ManifestWorkReplicaSets;
without this gate those objects are created but never processed):

```bash
oc --context=my-hub patch clustermanager cluster-manager --type=merge \
  -p '{"spec":{"workConfiguration":{"featureGates":[{"feature":"ManifestWorkReplicaSet","mode":"Enable"}]}}}'

oc --context=my-hub rollout status deployment/cluster-manager-work-controller \
  -n open-cluster-management-hub --timeout=300s
```

If need be, rename the kube context to `my-hub` after logging in; that's the name the rest of this guide uses:

```bash
oc config rename-context "$(oc config current-context)" my-hub
```

**Spoke cluster — import into ACM:** Log in to the second OpenShift cluster, rename its
context to `my-spoke` if need be, then import it into ACM from the hub using the
auto-import-secret method (ACM installs the klusterlet on the spoke automatically):

```bash
# On the spoke cluster
oc config rename-context "$(oc config current-context)" my-spoke

# From the hub, create the ManagedCluster resource (also creates the namespace)
oc --context=my-hub apply -f - <<'EOF'
apiVersion: cluster.open-cluster-management.io/v1
kind: ManagedCluster
metadata:
  name: my-spoke
  labels:
    cloud: auto-detect
    vendor: auto-detect
spec:
  hubAcceptsClient: true
  leaseDurationSeconds: 60
EOF

# Create a KlusterletAddonConfig so ACM installs its addons (search, policy, etc.)
oc --context=my-hub apply -f - <<'EOF'
apiVersion: agent.open-cluster-management.io/v1
kind: KlusterletAddonConfig
metadata:
  name: my-spoke
  namespace: my-spoke
spec:
  applicationManager:
    enabled: true
  certPolicyController:
    enabled: true
  policyController:
    enabled: true
  searchCollector:
    enabled: true
EOF

# Extract the spoke's kubeconfig into a standalone file
oc config view --context=my-spoke --minify --flatten > /tmp/spoke-kubeconfig.yaml

# Create the auto-import-secret on the hub — ACM uses this to install the
# klusterlet agent on the spoke, then deletes the secret automatically
oc --context=my-hub create secret generic auto-import-secret \
  -n my-spoke \
  --from-file=kubeconfig=/tmp/spoke-kubeconfig.yaml
rm -f /tmp/spoke-kubeconfig.yaml

# Wait for the spoke to join (may take 2-3 minutes)
oc --context=my-hub wait managedcluster my-spoke \
  --for=condition=ManagedClusterJoined --timeout=300s
oc --context=my-hub wait managedcluster my-spoke \
  --for=condition=ManagedClusterConditionAvailable --timeout=300s
```

Verify both clusters are ready:

```bash
oc --context=my-hub get mch multiclusterhub -n open-cluster-management \
  -o jsonpath='{.status.phase}'
# Should output: Running

oc --context=my-hub get managedclusters
# Should show local-cluster and my-spoke as JOINED=True, AVAILABLE=True
```

### Image registry

The hub cluster's OpenShift image registry must be exposed for backend image builds:

```bash
oc --context=my-hub get image.config.openshift.io/cluster \
  -o jsonpath='{.status.externalRegistryHostnames[0]}'
```

If the output is empty, the registry is not exposed. To expose it:

```bash
oc --context=my-hub patch configs.imageregistry.operator.openshift.io/cluster \
  --type merge -p '{"spec":{"defaultRoute":true}}'
```

### cert-manager

Required on the hub for trust distribution. Check if deployed:

```bash
oc --context=my-hub get deployment cert-manager -n cert-manager
```

If not installed, deploy it:

```bash
oc --context=my-hub apply \
  -f https://github.com/cert-manager/cert-manager/releases/download/v1.20.2/cert-manager.yaml
oc --context=my-hub rollout status deployment/cert-manager \
  -n cert-manager --timeout=120s
oc --context=my-hub rollout status deployment/cert-manager-webhook \
  -n cert-manager --timeout=120s
```

### Backend controller

The multicluster-mesh-addon controller runs on the hub. Check if deployed:

```bash
oc --context=my-hub get deployment multicluster-mesh-controller \
  -n multicluster-mesh-system
```

If not installed, build and deploy it:

```bash
cd <multicluster-mesh-addon-repo>

REGISTRY=$(oc --context=my-hub get image.config.openshift.io/cluster \
  -o jsonpath='{.status.externalRegistryHostnames[0]}')
INTERNAL_REGISTRY=image-registry.openshift-image-registry.svc:5000
BACKEND_NAMESPACE=multicluster-mesh-system
BACKEND_IMAGE_NAME=multicluster-mesh-addon
BACKEND_IMAGE_TAG=dev

# Login to the OpenShift image registry
podman login --tls-verify=false \
  -u $(oc --context=my-hub whoami | tr -d ':') \
  -p $(oc --context=my-hub whoami -t) \
  ${REGISTRY}

# Create the controller namespace
oc --context=my-hub create namespace ${BACKEND_NAMESPACE} \
  --dry-run=client -o yaml | oc --context=my-hub apply -f -

# Build and push the controller image
make images IMG=${REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}
podman push --tls-verify=false \
  ${REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}

# Deploy via Helm
helm upgrade --install ${BACKEND_IMAGE_NAME} chart/ \
  --kube-context=my-hub \
  --create-namespace \
  --namespace ${BACKEND_NAMESPACE} \
  --set image.repository=${INTERNAL_REGISTRY}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME} \
  --set image.tag=${BACKEND_IMAGE_TAG} \
  --wait --timeout 180s

# Verify
oc --context=my-hub rollout status deployment/multicluster-mesh-controller \
  -n ${BACKEND_NAMESPACE} --timeout=120s
```

### Frontend ConsolePlugin

The Fleet Service Mesh perspective is part of the OSSMC ConsolePlugin
(`ossmconsole`). The setup script deploys it with `--install-ossmc` — `hub`
or `both` are the supported targets (`spoke` alone is rejected: the hub
console plugin is what provides the Fleet Service Mesh perspective, so OSSMC
always includes the hub). Check if deployed:

```bash
oc --context=my-hub get consoleplugin ossmconsole
```

If not installed, build and deploy it:

```bash
cd <openshift-servicemesh-plugin-repo>

# Login to the OpenShift image registry (required before pushing)
REGISTRY=$(oc --context=my-hub get image.config.openshift.io/cluster -o jsonpath='{.status.externalRegistryHostnames[0]}')
podman login --tls-verify=false \
  -u $(oc --context=my-hub whoami | tr -d ':') \
  -p $(oc --context=my-hub whoami -t) \
  ${REGISTRY}

# The Makefile has no --context flag of its own; it always operates against
# whatever your current oc/kubeconfig context is, so switch to the hub first.
oc config use-context my-hub
make cluster-deploy
```

Because the hub runs only the headless Kiali (section 6a), the hub console's
OSSMC is Kiali-less: the Fleet Service Mesh perspective works there (it reads
mesh data through the console's own Kubernetes watch and ACM's multi-cluster
SDK, and its Observe links open the remote Kiali directly), but the
mesh perspectives that need a local Kiali server are unavailable on the hub
console. On the spoke console (with `--install-ossmc both`), OSSMC is fully
functional against the spoke's Kiali server.

> **Tip:** For iterative frontend development (live-reload with `make start`
> and a local Console via `make start-console`), see the "Frontend development"
> section in [DEV-INSTALL.md](DEV-INSTALL.md).

#### Tech preview gate (Fleet Service Mesh + Istios and Kialis list pages)

Fleet Service Mesh and Istios and Kialis list pages are an unsupported tech preview, off by default in production
— see [DEV-INSTALL.md — Tech preview gate](DEV-INSTALL.md#4a-tech-preview-gate) for the full
explanation of the `spec.internal.techPreview` field. For this demo:

- `make cluster-deploy` above already embeds `internal.techPreview: true` in the manifest it
  applies, so the Fleet Service Mesh perspective works immediately on whichever cluster you run
  it against — no extra step needed.
- `setup-demo-multicluster.sh --install-ossmc <hub|both>` uses `make ossmconsole-create`
  per selected cluster, which also already sets `techPreview: true` in its dev CR template — no
  extra step needed there either.
- If OSSMC was installed some other way on a cluster (hand-applied CR, existing install you
  don't want to recreate), enable it manually **on each cluster** that needs it — enabling it on
  the hub has no effect on the spoke, and vice versa:

  ```bash
  oc --context=my-hub patch ossmconsole ossmconsole -n ossmconsole --type=merge \
    -p '{"spec":{"internal":{"techPreview":true}}}'
  oc --context=my-spoke patch ossmconsole ossmconsole -n ossmconsole --type=merge \
    -p '{"spec":{"internal":{"techPreview":true}}}'
  ```

### Clean state

The following must NOT be present on either cluster:

- No OSSM operator (no CSV, no subscription, no `sailoperator.io` or `istio.io` CRDs)
- No existing MultiClusterMesh CRs
- No existing Istio CRs
- No demo ManagedClusterSet, per-namespace bindings, or Placements already in use

Verify the clean state on both clusters:

```bash
# Hub
oc --context=my-hub get csv --all-namespaces | grep -i servicemesh
# Should return nothing

oc --context=my-hub get crd | grep -E 'sailoperator|istio'
# Should return nothing

oc --context=my-hub get multiclustermesh --all-namespaces
# Should return "No resources found"

# Spoke
oc --context=my-spoke get csv --all-namespaces | grep -i servicemesh
# Should return nothing

oc --context=my-spoke get crd | grep -E 'sailoperator|istio'
# Should return nothing
```

---

## 1. Create a ManagedClusterSet

```bash
oc --context=my-hub apply -f - <<'EOF'
apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSet
metadata:
  name: demo-cluster-set
EOF

oc --context=my-hub label managedcluster local-cluster \
  cluster.open-cluster-management.io/clusterset=demo-cluster-set --overwrite

oc --context=my-hub label managedcluster my-spoke \
  cluster.open-cluster-management.io/clusterset=demo-cluster-set --overwrite
```

## 2. Create MCM namespaces, bindings, and Placements

Only MCM namespaces need to be created manually on the hub. Control plane namespaces
are created automatically by the controller via ManifestWork on each cluster.

```bash
oc --context=my-hub create namespace unsecure-mcm-ns
oc --context=my-hub create namespace secure-mcm-ns

# Bind the set and create a Placement separately in each MCM namespace.
oc --context=my-hub apply -f - <<'EOF'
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
---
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
EOF

for ns in unsecure-mcm-ns secure-mcm-ns; do
  placement="${ns%-mcm-ns}-demo-placement"
  oc --context=my-hub wait managedclustersetbinding/demo-cluster-set -n "$ns" \
    --for=condition=Bound --timeout=120s
  oc --context=my-hub get placement "$placement" -n "$ns" -o yaml
  oc --context=my-hub get placementdecision -n "$ns" \
    -l cluster.open-cluster-management.io/placement="$placement" -o yaml
done
```

Wait for each Placement's `status.numberOfSelectedClusters` and its generated decision entries to show both `local-cluster` and `my-spoke` before creating MCMs. The ClusterSet is cluster scoped; each binding and Placement is in its MCM namespace. The explicit `clusterSets` list avoids selecting clusters from any other set bound to that namespace. If a decision is missing, check the hub-side ManagedCluster `cluster.open-cluster-management.io/clusterset` label, Binding `Bound` condition, Placement conditions, predicates, and all labeled PlacementDecision slices.

## 3. Deploy cert-manager Issuer chain

The `secure-mcm` MCM uses cert-manager for trust distribution. The controller creates
Certificates in the MCM's namespace, so the Issuer must live there too.

```bash
oc --context=my-hub apply -n secure-mcm-ns -f - <<'EOF'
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
```

Wait for the root CA certificate to become Ready:

```bash
oc --context=my-hub wait certificate mesh-root-ca -n secure-mcm-ns \
  --for=condition=Ready --timeout=60s
```

## 4. Create MCM CRs

The OSSM operator is a prerequisite. Install it on both clusters via an OLM
subscription before creating the meshes:

```bash
for ctx in my-hub my-spoke; do
  oc --context=${ctx} apply -f - <<'EOF'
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
done

# Wait for the OSSM operator CSV on both clusters
for ctx in my-hub my-spoke; do
  until oc --context=${ctx} get csv -n openshift-operators 2>/dev/null \
    | grep -q servicemeshoperator3; do
    echo "Waiting for OSSM operator CSV on ${ctx}..."
    sleep 10
  done
  CSV=$(oc --context=${ctx} get csv -n openshift-operators -o name \
    | grep servicemeshoperator3)
  oc --context=${ctx} wait ${CSV} -n openshift-operators \
    --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s
done
```

Now create both MultiClusterMesh CRs. The controller will reconcile them and perform the
following automatically on both `local-cluster` and `my-spoke`:

1. Create the auto-derived control plane namespace (reported in `status.controlPlaneNamespace`) with the cluster's network identity label
2. Distribute `cacerts` secrets (for `secure-mcm` — requires cert-manager trust chain)
3. Create `ManagedServiceAccount` tokens and distribute remote secrets for cross-cluster
  endpoint discovery

```bash
oc --context=my-hub apply -f - <<'EOF'
apiVersion: mesh.open-cluster-management.io/v1alpha1
kind: MultiClusterMesh
metadata:
  name: unsecure-mcm
  namespace: unsecure-mcm-ns
spec:
  placementRef:
    name: unsecure-demo-placement
EOF

oc --context=my-hub apply -f - <<'EOF'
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
```

After MCM Status is `Ready=True`, proceed to section 6 to install Istio with the ACM policies. Check MCM status with:

```bash
oc --context=my-hub get multiclustermesh -A -o custom-columns='NAME:.metadata.name,NAMESPACE:.metadata.namespace,READY:.status.conditions[?(@.type=="Ready")].status'
```

Here `Ready=True` confirms the add-on reconciled the selected clusters, including cacerts trust distribution for `secure-mcm`. Inspect Istio separately. `PlacementNotFound` points to a missing same-namespace Placement; `NoClustersSelected` calls for checking Binding, ClusterSet membership, Placement conditions, and generated decisions.

## 5. Monitor reconciliation progress

```bash
# Read the derived control plane namespaces (needed for the Istio CRs in section 6)
oc --context=my-hub get multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}'
oc --context=my-hub get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}'

# Watch per-cluster TrustDistributed condition
oc --context=my-hub get multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  -o jsonpath='{.status.clusterStatus}' | jq .
oc --context=my-hub get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.clusterStatus}' | jq .
```

## 6. Configure Istio with ACM policies (recommended)

The controller creates the auto-derived control plane namespace, distributes trust, and
exchanges discovery credentials, but it does **not** create Istio CRs, IstioCNI, or
east-west gateways — you configure the mesh control plane yourself. The recommended way
(from the [multicluster-mesh-addon user guide][addon-user-guide]) is ACM
`ConfigurationPolicy` objects applied on the hub: hub templates resolve the per-cluster
values at propagation time, so no direct spoke access is needed, and clusters that join
the Placement later get Istio automatically. This is also exactly what
`setup-demo-multicluster.sh` does.

Three contracts to get right:

- **The mesh name is both the `meshID` and the CA trust domain.** The addon derives the
  trust domain from the `MultiClusterMesh` name (`GetTrustDomain()`), so the Istio CR must
  set `values.global.meshID` and `values.meshConfig.trustDomain` to the mesh name
  (`secure-mcm`), or the secure mesh's mTLS identities will not validate.
- **Each cluster gets an east-west gateway** (Gateway API, in the control plane
  namespace, labeled with the cluster's network). The mesh is multi-network — hub and
  spoke are separate networks — so cross-cluster traffic flows through these gateways.
- **Scope each istiod with `values.meshConfig.discoverySelectors`.** The demo runs
  several independent meshes (with different CAs) on every cluster, and each istiod
  otherwise writes its root certificate into the `istio-ca-root-cert` ConfigMap of
  *every* namespace — the istiods then endlessly overwrite each other, and a pod whose
  sidecar mounts the ConfigMap while a foreign root is in it stays stuck in `Init` with
  `x509: certificate signed by unknown authority` errors. Give each mesh a disjoint set:
  its control plane namespace plus every namespace its workloads run in (e.g.
  `secure-mcm-testapp`). The control plane namespace and test-app namespaces have the
  same names on every selected cluster, so one selector list in the policy serves them
  all, and remote-cluster discovery reads those same namespaces. `setup-demo-multicluster.sh`
  sets these automatically; add them by hand if you create the Istio CRs yourself.

### IstioCNI (once per cluster, required on OpenShift before any Istio CR can become Ready)

IstioCNI is a cluster-level prerequisite, not a per-mesh resource: apply one policy bound
to a Placement that covers every cluster needing CNI (both demo Placements select the
same two clusters, so either works as the vehicle). Do not re-apply it per mesh.

```bash
oc --context=my-hub apply -n unsecure-mcm-ns -f - <<'EOF'
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-istiocni
spec:
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: istiocni-namespace
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: v1
                kind: Namespace
                metadata:
                  name: istio-cni
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: istiocni-cr
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: sailoperator.io/v1
                kind: IstioCNI
                metadata:
                  name: default
                spec:
                  namespace: istio-cni
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: binding-istiocni
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: unsecure-demo-placement
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-istiocni
EOF

oc --context=my-hub wait --for=jsonpath='{.status.compliant}'=Compliant \
  policy/policy-istiocni -n unsecure-mcm-ns --timeout=10m
```

### Per-mesh Istio control plane policy (Istio CR + east-west gateway)

One policy per mesh, in the mesh's namespace (hub template lookups are restricted to the
policy's namespace), bound to that mesh's Placement. The hub templates resolve per
cluster: the control plane namespace is looked up from the mesh status, the cluster name
is the `ManagedCluster` name, and the network is the `topology.istio.io/network` label
(falling back to the cluster name).

The demo runs **two meshes on the same clusters**, so the Istio CRs need distinct names
(`unsecure-cp` / `secure-cp`) — the addon's stock `policy-istio-control-plane.yaml`
sample creates `Istio/default` and is intended for one mesh per cluster only. The Sail
operator derives each istiod's revision from its Istio CR name, and mesh-hello's
namespace is injection-labeled with that revision; the east-west gateways carry the same
`istio.io/rev` label so each gateway is programmed by its own mesh's istiod (without the
label, no istiod claims the gateway — it stays `Programmed=False` and no service is
deployed).

The mesh must have reported `status.controlPlaneNamespace` first (section 5), or the
hub-template lookup fails. Policy for the secure mesh:

```bash
oc --context=my-hub apply -n secure-mcm-ns -f - <<'EOF'
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-istio-secure-mcm
spec:
  remediationAction: enforce
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: istio-cp-secure-mcm
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: sailoperator.io/v1
                kind: Istio
                metadata:
                  name: secure-cp
                spec:
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                  values:
                    meshConfig:
                      trustDomain: 'secure-mcm'
                      discoverySelectors:
                      - matchExpressions:
                        - key: kubernetes.io/metadata.name
                          operator: In
                          values:
                          - '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                          - secure-mcm-testapp
                    global:
                      meshID: 'secure-mcm'
                      multiCluster:
                        clusterName: '{{hub .ManagedClusterName hub}}'
                      network: '{{hub (index .ManagedClusterLabels "topology.istio.io/network") | default .ManagedClusterName hub}}'
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: istio-gw-secure-mcm
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: gateway.networking.k8s.io/v1
                kind: Gateway
                metadata:
                  name: eastwestgateway
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                  labels:
                    # Gateway ownership: the demo runs one revision-scoped istiod
                    # per mesh on the same cluster, and a Gateway API gateway is only
                    # programmed by the istiod whose revision matches this label.
                    istio.io/rev: 'secure-cp'
                    topology.istio.io/network: '{{hub (index .ManagedClusterLabels "topology.istio.io/network") | default .ManagedClusterName hub}}'
                spec:
                  gatewayClassName: istio
                  listeners:
                    - name: cross-network
                      hostname: "*.local"
                      port: 15443
                      protocol: TLS
                      tls:
                        mode: Passthrough
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: binding-istio-secure-mcm
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: secure-demo-placement
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-istio-secure-mcm
EOF
```

Repeat for `unsecure-mcm` in `unsecure-mcm-ns` with Istio CR name `unsecure-cp`
(or let `setup-demo-multicluster.sh` create both). `pruneObjectBehavior:
DeleteIfCreated` means deleting the policy later also removes the objects it created.

### Verify

Policy compliance confirms the desired resources exist; runtime readiness must be
checked separately (both are also verified by the script):

```bash
# Policy compliance, then per-cluster compliance
oc --context=my-hub wait --for=jsonpath='{.status.compliant}'=Compliant \
  policy/policy-istio-secure-mcm -n secure-mcm-ns --timeout=15m
for CLUSTER_NAME in local-cluster my-spoke; do
  oc --context=my-hub wait \
    --for="jsonpath={.status.status[?(.clustername==\"${CLUSTER_NAME}\")].compliant}=Compliant" \
    policy/policy-istio-secure-mcm -n secure-mcm-ns --timeout=15m || break
done

# Runtime readiness on each spoke (replace the context)
SECURE_CP_NS=$(oc --context=my-hub get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}')
for CONTEXT in my-hub my-spoke; do
  oc --context="$CONTEXT" wait --for=condition=Ready \
    istio.sailoperator.io/secure-cp --timeout=15m || break
  oc --context="$CONTEXT" wait --for=condition=Available \
    deployment/istiod -n "$SECURE_CP_NS" --timeout=15m || break
  oc --context="$CONTEXT" wait --for=jsonpath='{.status.loadBalancer.ingress}' \
    service/eastwestgateway-istio -n "$SECURE_CP_NS" --timeout=15m || break
done
```

### Alternative: direct application on each cluster

If the governance-policy-framework is not available on the spokes (the demo's
`KlusterletAddonConfig` enables the policy controller, so it is), Istio can be applied
directly with spoke contexts — the same CRs and gateway, with the per-cluster values
substituted by hand. See [Configure Istio (Manual)][addon-istio-manual] in the addon
docs for the full procedure and sample manifests. The values contract is the same:
`namespace` = `status.controlPlaneNamespace`, `meshID` and `trustDomain` = the mesh
name, `multiCluster.clusterName` = the ManagedCluster name, `network` = the cluster's
`topology.istio.io/network` label (defaults to the cluster name).

## 6a. Kiali for the secure mesh (spoke home + hub remote, ACM-distributed)

One production Kiali observes **`secure-mcm` only**, installed `--install-kiali true`
(the default). It is distributed through ACM policies like everything else — the
production `kiali-ossm` operator from OperatorHub, a full Kiali CR (the server) on the
**spoke**, and a headless remote CR (`deployment.remote_cluster_resources_only: true`:
service account + viewer RBAC + OAuthClient, no pod) on the **hub**. The server lives
on the spoke because the hub already carries ACM, observability, and three istiods.

```
      ACM hub (mesh clusterName: local-cluster)             SPOKE (mesh clusterName: my-spoke)
┌───────────────────────────────────────────────┐   ┌───────────────────────────────────────────┐
│ kiali-ossm OLM operator ← policy-kiali-operator│   │ kiali-ossm OLM operator ← same policy    │
│ headless CR kiali-secure-mesh ← policy-kiali-  │   │ full CR kiali-secure-mesh                │
│  remote-hub                                   │   │  → Kiali server pod + route (secure CP ns)│
│  ├─ kiali-secure-mesh-service-account         │   │ kiali-multi-cluster-secret               │
│  │   + cluster-wide viewer RBAC (CWA)         │   │  ← policy-kiali-secret (key local-cluster)│
│  └─ OAuthClient redirect → spoke route        │   │ prometheus → hub Observatorium (obs step) │
│ kiali-hub-kubeconfig secret (script-minted    │   │ OSSMC dev plugin (untouched make flow)    │
│  token; hub-only, feeds the lookup template)  │   │                                           │
│ OSSMC dev plugin — Kiali-less on this console │   │                                           │
└───────────────────────────────────────────────┘   └───────────────────────────────────────────┘
  policy-kiali-operator   → secure-demo-placement (both clusters)
  policy-kiali-secure-mesh → kiali-home-placement (spoke only)
  policy-kiali-remote-hub  → kiali-remote-placement (hub only)
  policy-kiali-secret      → kiali-home-placement (spoke only)
```

The Kiali dropdown shows **`my-spoke`** (home, from `kubernetes_config.cluster_name`)
and **`local-cluster`** — the hub's *mesh* cluster name — not `my-hub`, because Kiali
keys remote clusters by the identity Istio reports in the telemetry.

### The four policies

All four ConfigurationPolicies live in `secure-mcm-ns` with `pruneObjectBehavior:
DeleteIfCreated`; the setup script applies Placements/Policies/PlacementBindings
hub-side (like the Istio policies in section 6). `metadata.namespace` on each Kiali CR
resolves through the same hub-template lookup the Istio CRs use:

```yaml
namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
```

1. **`policy-kiali-operator`** (→ `secure-demo-placement`): the OLM Subscription
   `kiali-ossm`, channel `stable`. The operator env vars ride in the Subscription's
   `spec.config.env` — OLM re-applies them on every Deployment re-render, so they
   survive CSV upgrades:

   ```yaml
   config:
     env:
     - name: ALLOW_AD_HOC_OSSMCONSOLE_IMAGE   # dev OSSMC plugin image
       value: "true"
     - name: ALLOW_AD_HOC_KIALI_IMAGE         # open for dev Kiali server images
       value: "true"
     - name: ALLOW_AD_HOC_KIALI_NAMESPACE     # open for Kiali CRs in any namespace
       value: "true"
     - name: KIALI_CR_ALLOWED_NAMESPACES      # Kiali/OSSMConsole CRs accepted anywhere
       value: "**"
   ```

   The operator subscription is deployed whenever Kiali **or** OSSMC is requested —
   the same operator reconciles the OSSMConsole CR. With `--install-kiali false
   --install-ossmc hub|both` you still get the operator, just no Kiali CRs.

2. **`policy-kiali-secure-mesh`** (→ `kiali-home-placement`): the spoke's full Kiali CR
   `kiali-secure-mesh` in the secure control plane namespace. `deployment.instance_name`
   is set explicitly so the service account, service, route, and OAuthClient all derive
   from it. `cluster_wide_access: true` covers the remote view with cluster-wide viewer
   RBAC (per-namespace remote RBAC from discovery selectors is a dev-operator-only
   feature), while `deployment.discovery_selectors.default` scopes the UI to
   `secure-mcm` — the same two namespaces (`<cp ns>`, `secure-mcm-testapp`) the istiod
   is scoped to in section 6. `kubernetes_config.cluster_name: '{{hub
   .ManagedClusterName hub}}'` equals the spoke's Istio `multiCluster.clusterName`.

3. **`policy-kiali-remote-hub`** (→ `kiali-remote-placement`): the hub's headless CR.
   With `remote_cluster_resources_only: true`, `openshift` auth, and impersonation
   disabled, `auth.openshift.redirect_uris` is **required** — the operator creates the
   hub OAuthClient that sends the login handshake back to the spoke Kiali at
   `https://kiali-secure-mesh-<cp-ns>.<spoke-domain>/api/auth/callback/local-cluster`.
   Hub templates cannot read a managed cluster's routes, so the script reads the spoke
   route host directly and interpolates it (deterministic pre-computed host as the
   fallback).

4. **`policy-kiali-secret`** (→ `kiali-home-placement`): the spoke's
   `kiali-multi-cluster-secret`, labeled `kiali.io/kiali-multi-cluster-secret: "true"`
   (the label triggers the operator watch that rolls the Kiali pod when the secret
   appears) with a single data key `local-cluster` holding the hub kubeconfig. The
   data is filled by a hub template that `lookup`s a script-minted hub-side secret:

   ```yaml
   data:
     local-cluster: '{{hub (lookup "v1" "Secret" .PolicyMetadata.namespace "kiali-hub-kubeconfig").data.kubeconfig hub}}'
   ```

   The source secret lives in `secure-mcm-ns` — the policy's own namespace —
   because the protected hub restricts hub-template lookups to the policy's
   namespace; the template resolves it through `.PolicyMetadata.namespace` for
   the same reason.

The only steps done directly by the script (a policy genuinely cannot do them):
applying the Placements/Policies/PlacementBindings themselves, reading the spoke
route host for the redirect URI, minting the hub service-account token
(`oc create token kiali-secure-mesh-service-account -n <cp-ns> --duration=8760h`,
re-minted on every install run), and packaging it into the hub-side
`kiali-hub-kubeconfig` secret (in `secure-mcm-ns`). The kubeconfig's server URL and
CA come from the hub login context; when that context carries no CA (for example
an `oc login --insecure` kubeconfig), the script falls back to the hub's
`kube-root-ca.crt` cluster root CA — without a CA the Kiali server cannot verify
the hub API server and crash-loops. Since the secret policy re-renders its lookup
on every evaluation, a re-minted token (or corrected CA) re-propagates without any
manual rollout.

**Install order matters** (the script handles it): operator first (both clusters wait
for the CSV), spoke full CR → spoke route, then the hub headless CR (its OAuthClient
needs the route host), then the token mint → hub secret → secret policy → Kiali pod
rollout. A re-run is idempotent: identical `musthave` objects re-apply, the token is
re-minted, and the secrets converge.

### Verify

```bash
# All four policies Compliant
oc --context=my-hub get policy -n secure-mcm-ns | grep kiali

# Operator CSV on both clusters
oc --context=my-hub  get csv -n openshift-operators | grep kiali
oc --context=my-spoke get csv -n openshift-operators | grep kiali

# Spoke: one production Kiali pod + route + the secret (key local-cluster)
oc --context=my-spoke get kiali -A
oc --context=my-spoke get route kiali-secure-mesh -n $SECURE_CP_NS -o jsonpath='{.spec.host}'
oc --context=my-spoke get secret kiali-multi-cluster-secret -n $SECURE_CP_NS \
  -o jsonpath='{.data}' | jq 'keys'

# Hub: no Kiali pod/route, headless CR Successful, service account + OAuthClient
oc --context=my-hub get kiali -A
oc --context=my-hub get sa kiali-secure-mesh-service-account -n $SECURE_CP_NS
oc --context=my-hub get oauthclient kiali-secure-mesh-$SECURE_CP_NS -o yaml | grep redirect
```

Then open the Kiali route URL (the script prints it at the end of the install): the
dropdown lists `my-spoke` and `local-cluster`; log in to each with that cluster's
credentials. Traffic from both clusters appears in the graph a few minutes after
`--enable-observability true` has federated the metrics.

### Troubleshooting

- **Graph page shows "Metrics are disabled" / a "Connecting to Prometheus" banner** —
  the Kiali server cannot verify the hub Observatorium's TLS. The CA bundle must
  reach the pod as `/kiali-cabundle/additional-ca-bundle.pem`, and the Kiali
  operator only projects ConfigMaps named `<instance_name>-cabundle` — so the
  bundle ConfigMap is `kiali-secure-mesh-cabundle` (the observability script
  derives the name from `--kiali-name`). The server loads CA bundles at startup,
  so after the ConfigMap appears the Kiali pod restarts once more.
- **Dropdown missing `local-cluster` / "remote cluster not reachable"** — check the
  spoke secret's data key and label (`kiali.io/kiali-multi-cluster-secret: "true"`),
  then restart the Kiali pod: the mounted secret only re-reads at pod start.
- **Hub headless CR stuck with "redirect URIs ... not specified"** —
  `policy-kiali-remote-hub` could not see the spoke route; check that the spoke Kiali
  CR reached `Successful` and its route exists before the headless policy is applied
  (the script enforces this order).
- **Secret policy stuck with an agent error like "the apiVersion and kind are
  required" or "the namespace argument is restricted to secure-mcm-ns"** — the hub
  template in `policy-kiali-secret` failed to render. `lookup` needs a real
  apiVersion (`"v1"` for core objects), and the protected hub only resolves lookups
  in the policy's own namespace — which is why `kiali-hub-kubeconfig` lives in
  `secure-mcm-ns` and can't move elsewhere. Read the rendered error with
  `oc --context=my-spoke logs -n open-cluster-management-agent-addon
  deployment/governance-policy-framework | grep "Failed to process"`.
- **"ad-hoc image" or "namespace not allowed" abort from the operator** — the
  Subscription's `spec.config.env` is the only way to lose those gates: someone
  recreated the `kiali-ossm` Subscription without the `config` block.
- **`KIALI_CR_ALLOWED_NAMESPACES` behavior varies by operator version** — older
  operators ignore it, newer ones default to operator-namespace-only; `**` is correct
  either way here.

## 7. Create standalone Istio CRs

These "Bring Your Own" Istio CRs are independent control planes not associated with any MCM.
The frontend discovers them via ACM Search but does not consider them "managed". Each lives on a
different cluster to demonstrate cross-cluster discovery. The OSSM operator must already
be installed (it was installed as a prerequisite in section 4).

**On the hub:**

```bash
oc --context=my-hub create namespace discovered-hub-ns \
  --dry-run=client -o yaml | oc --context=my-hub apply -f -

oc --context=my-hub apply -f - <<'EOF'
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: discovered-hub-istio
spec:
  namespace: discovered-hub-ns
  values:
    meshConfig:
      # Keep this istiod out of the other meshes' namespaces — see the third
      # contract in section 6.
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - discovered-hub-ns
    # The discovered control planes carry no workloads; one modest replica
    # (instead of the Sail defaults) lets the third istiod schedule on hubs
    # already running ACM observability plus two mesh control planes.
    pilot:
      replicaCount: 1
      # The operator creates an HPA for istiod by default, which scales the
      # deployment past replicaCount — disable it for the demo control planes.
      autoscaleEnabled: false
      resources:
        requests:
          cpu: 100m
          memory: 512Mi
    global:
      meshID: discovered-hub-id
      multiCluster:
        clusterName: local-cluster
      network: network1
EOF
```

**On the spoke:**

```bash
oc --context=my-spoke create namespace discovered-spoke-ns \
  --dry-run=client -o yaml | oc --context=my-spoke apply -f -

oc --context=my-spoke apply -f - <<'EOF'
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: discovered-spoke-istio
spec:
  namespace: discovered-spoke-ns
  values:
    meshConfig:
      # Keep this istiod out of the other meshes' namespaces — see the third
      # contract in section 6.
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - discovered-spoke-ns
    pilot:
      replicaCount: 1
      autoscaleEnabled: false
      resources:
        requests:
          cpu: 100m
          memory: 512Mi
    global:
      meshID: discovered-spoke-id
      multiCluster:
        clusterName: my-spoke
      network: network2
EOF
```

## 8. Verification

```bash
# MCM CRs and their status
oc --context=my-hub get multiclustermesh --all-namespaces

# All Istio CRs on hub (2 policy-created MCM CRs + 1 standalone)
oc --context=my-hub get istios --all-namespaces

# All Istio CRs on spoke (2 policy-created MCM CRs + 1 standalone)
oc --context=my-spoke get istios --all-namespaces

# Control plane namespaces on hub (created by controller + discovered-mesh namespaces)
oc --context=my-hub get namespaces | grep -E 'unsecure|secure|discovered'

# Control plane namespaces on spoke (created by controller + discovered-mesh namespaces)
oc --context=my-spoke get namespaces | grep -E 'unsecure|secure|discovered'

# OSSM operator status on both clusters
oc --context=my-hub get csv -n openshift-operators | grep servicemesh
oc --context=my-spoke get csv -n openshift-operators | grep servicemesh

# ManifestWorks on both clusters
oc --context=my-hub get manifestwork -n local-cluster
oc --context=my-hub get manifestwork -n my-spoke

# Trust distribution (for secure-mcm)
oc --context=my-hub get certificates -n secure-mcm-ns
oc --context=my-hub get manifestwork -n local-cluster | grep cacerts
oc --context=my-hub get manifestwork -n my-spoke | grep cacerts

# Per-cluster conditions
oc --context=my-hub get multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  -o jsonpath='{.status.clusterStatus}' | jq .
oc --context=my-hub get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.clusterStatus}' | jq .
```

Expected results:

- 2 MCMs both with `Ready=True`. For `secure-mcm` (trust configured), per-cluster status
shows `TrustDistributed: True` on both `local-cluster` and `my-spoke`. `unsecure-mcm` has
no trust configured, so its per-cluster status is recorded without a `TrustDistributed`
condition (the UI's Trust Status card reports trust as not configured for it)
- Control plane namespaces (the auto-derived names from `status.controlPlaneNamespace`)
exist on both clusters (created by controller) and are labeled with `topology.istio.io/network`
- OSSM operator CSV in `Succeeded` phase on both clusters (installed as a prerequisite in section 4)
- 4 Istio CRs total (2 per cluster, created manually in section 6) plus 2 standalone
discovered CRs
- cert-manager `Certificate` resources in `secure-mcm-ns` with `Ready=True`
- `multicluster-mesh-cacerts` ManifestWork in both `local-cluster` and `my-spoke`
namespaces (for `secure-mcm`)

Note: The controller tracks reconciliation and trust distribution in the MCM status.
Control plane readiness (istiod), IstioCNI, and gateway health are visible in the Istio
CRs you created manually — check those directly on each cluster.

## 9. (Optional) Deploy the mesh-hello test application

Deploy a browser-accessible test app that shows cluster identity, mesh connectivity,
and mTLS status. [`deploy-mesh-hello.sh`](deploy-mesh-hello.sh) installs on **one cluster
per invocation**; for a multi-cluster mesh, run it once on each cluster with the same
`-m`/`-n` and a different `-c`.

The setup script deploys mesh-hello automatically when `--install-mesh-hello true`
(default). On managed clusters the MCM CR lives on the ACM hub, so the spoke
invocation passes `--mcm-context my-hub`. Observability is separate and disabled by
default; pass `--enable-observability true` (with mesh-hello enabled) to also run
[`enable-mesh-observability.sh`](enable-mesh-observability.sh) on both clusters with
`--app-namespaces secure-mcm-testapp` to collect mesh-hello metrics. The spoke
invocation additionally patches the secure-mesh Kiali CR (section 6a) with the
Observatorium URL and TLS bundle so the Kiali graphs read the federated metrics.
If the
demo was installed without observability, rerun the setup command with
`--enable-observability true install` to enable it later. Both operations are
idempotent. See [ENABLE-MESH-OBSERVABILITY.md](ENABLE-MESH-OBSERVABILITY.md) for details.

Manual example for the `secure-mcm` mesh:

```bash
cd <openshift-servicemesh-plugin-repo>

# Cluster where the MCM CR exists (local-cluster in this demo)
hack/fleet-mesh/deploy-mesh-hello.sh \
  -c my-hub -m secure-mcm -n secure-mcm-ns install

# Second cluster in the mesh — workloads here; MCM CR read from hub
hack/fleet-mesh/deploy-mesh-hello.sh \
  -c my-spoke --mcm-context my-hub \
  -m secure-mcm -n secure-mcm-ns install
```

Each run creates a `secure-mcm-testapp` namespace on that cluster with frontend,
backend, and an OpenShift Route. The page auto-refreshes every 10 seconds and shows
the Istio `multiCluster.clusterName` for that cluster.

To remove, run `uninstall` on each cluster the same way:

```bash
hack/fleet-mesh/deploy-mesh-hello.sh \
  -c my-hub -m secure-mcm -n secure-mcm-ns uninstall
hack/fleet-mesh/deploy-mesh-hello.sh \
  -c my-spoke --mcm-context my-hub \
  -m secure-mcm -n secure-mcm-ns uninstall
```

## Demo Tips

### Simulating a degraded cluster

To simulate a degraded state for a cluster (e.g. spoke goes unhealthy), you can delete
the controller's ManifestWorks on the target cluster. The label matches every
mesh-owned ManifestWork for that mesh namespace on the cluster (the control plane
namespace ManifestWork and, for `secure-mcm`, the cacerts ManifestWork). The
controller will re-create them on the next reconcile.

```bash
# All mesh-owned ManifestWorks for secure-mcm-ns on my-spoke
oc --context=my-hub delete manifestwork \
  -n my-spoke -l mesh.open-cluster-management.io/mesh-namespace=secure-mcm-ns
```

Re-create by triggering a reconcile (e.g. annotate an MCM):

```bash
oc --context=my-hub annotate multiclustermesh unsecure-mcm -n unsecure-mcm-ns \
  reconcile-trigger="$(date +%s)" --overwrite
```

### Disable tech preview

Today the Fleet Service Mesh perspective and Istios and Kialis list pages is disabled by default. You must enable those features by setting `internal.techPreview: true` in the OSSMConsole CR. Likewise, if OSSMC has tech preview enabled but you want to disable it (for example, to see those features hidden), set `internal.techPreview: false`.

```bash
oc patch ossmconsole ossmconsole -n ossmconsole --type=merge -p '{"spec":{"internal":{"techPreview":false}}}'
```

Run this command to toggle that internal.techPreview boolean (if its `true`, this sets
it to `false`; if its `false`, this sets it to `true`):

```bash
oc patch ossmconsole ossmconsole -n ossmconsole --type=merge -p "$(oc get ossmconsole ossmconsole -n ossmconsole -o json | jq -c '{spec: {internal: {techPreview: ((.spec.internal.techPreview // false) | not)}}}')"
```

### Create test users

If you want to test with different users (as opposed to the `kubeadmin` user), there is a hack script [openshift-create-test-users.sh](https://github.com/kiali/kiali/blob/master/hack/openshift-create-test-users.sh) in the Kiali server repo that creates htpasswd users, OpenShift groups, and ClusterRoleBindings.

The examples below create two users on the spoke cluster (their passwords will be the same as their usernames):

- `bob` — bound to the existing `cluster-admin` ClusterRole (same effective access as `kubeadmin`)
- `mary` — bound to the script's default `kiali-test-user` ClusterRole (`get`/`list` on `namespaces`, `get` on `pods/log`)

```bash
cd <kiali-server-repo>

# Mary — default script permissions
./hack/openshift-create-test-users.sh \
  --context my-spoke \
  --user mary:mary:test-users

# Bob — cluster-admin (kubeadmin-equivalent)
./hack/openshift-create-test-users.sh \
  --context my-spoke \
  --role cluster-admin \
  --user bob:bob:test-users
```

OAuth pods roll out after the htpasswd secret is updated; allow ~30 seconds before logging in as the new users.

## Teardown

Reverse order of installation. Delete workloads first, then Istio resources, then MCMs
(which triggers controller cleanup of ManifestWorks), then infrastructure.

```bash
# 1. Remove the test app (skip if you never deployed it)
cd <openshift-servicemesh-plugin-repo>
hack/fleet-mesh/deploy-mesh-hello.sh -c my-hub -m unsecure-mcm -n unsecure-mcm-ns uninstall

# 2. Delete standalone Istio CRs (not managed by the controller)
oc --context=my-hub delete istio discovered-hub-istio --ignore-not-found
oc --context=my-spoke delete istio discovered-spoke-istio --ignore-not-found

# 3. Delete the Istio installation policies — pruneObjectBehavior: DeleteIfCreated
#    removes the MCM-managed Istio CRs, east-west gateways, and IstioCNI they created
oc --context=my-hub delete placementbinding binding-istiocni -n unsecure-mcm-ns --ignore-not-found
oc --context=my-hub delete policy policy-istiocni -n unsecure-mcm-ns --ignore-not-found
oc --context=my-hub delete placementbinding binding-istio-unsecure-mcm -n unsecure-mcm-ns --ignore-not-found
oc --context=my-hub delete policy policy-istio-unsecure-mcm -n unsecure-mcm-ns --ignore-not-found
oc --context=my-hub delete placementbinding binding-istio-secure-mcm -n secure-mcm-ns --ignore-not-found
oc --context=my-hub delete policy policy-istio-secure-mcm -n secure-mcm-ns --ignore-not-found

# 3a. Belt and suspenders: prune runs asynchronously, so delete the objects explicitly
#     in case the policy framework is already gone
oc --context=my-hub delete istio unsecure-cp secure-cp --ignore-not-found
oc --context=my-spoke delete istio unsecure-cp secure-cp --ignore-not-found
oc --context=my-hub delete istiocni default --ignore-not-found
oc --context=my-spoke delete istiocni default --ignore-not-found
oc --context=my-hub delete namespace istio-cni --ignore-not-found
oc --context=my-spoke delete namespace istio-cni --ignore-not-found

# 5. Delete MCM CRs (controller cleans up all ManifestWorks automatically)
oc --context=my-hub delete multiclustermesh unsecure-mcm -n unsecure-mcm-ns --ignore-not-found
oc --context=my-hub delete multiclustermesh secure-mcm -n secure-mcm-ns --ignore-not-found

# 6. Wait for controller-managed ManifestWorks to be cleaned up on both clusters
until [ "$(oc --context=my-hub get manifestwork -n local-cluster -o name 2>/dev/null \
  | grep multicluster-mesh | wc -l)" -eq 0 ] && \
  [ "$(oc --context=my-hub get manifestwork -n my-spoke -o name 2>/dev/null \
  | grep multicluster-mesh | wc -l)" -eq 0 ]; do
  echo "Waiting for ManifestWork cleanup..."
  sleep 5
done

# 7. Remove cert-manager trust chain and cert-manager
# cert-manager was installed via `oc apply -f`, not Helm — delete by manifest so
# the CRDs, ClusterRoles, and webhook configurations are removed too
oc --context=my-hub delete certificate cacerts-local-cluster cacerts-my-spoke mesh-root-ca \
  -n secure-mcm-ns --ignore-not-found
oc --context=my-hub delete issuer mesh-root-ca -n secure-mcm-ns --ignore-not-found
oc --context=my-hub delete --ignore-not-found \
  -f https://github.com/cert-manager/cert-manager/releases/download/v1.20.2/cert-manager.yaml
oc --context=my-hub delete namespace cert-manager --ignore-not-found

# 8. Remove demo Placements and bindings, then cluster labels and ManagedClusterSet
for ns in unsecure-mcm-ns secure-mcm-ns; do
  placement="${ns%-mcm-ns}-demo-placement"
  oc --context=my-hub delete placement "$placement" -n "$ns" --ignore-not-found
  oc --context=my-hub delete managedclustersetbinding demo-cluster-set -n "$ns" --ignore-not-found
done

oc --context=my-hub label managedcluster local-cluster \
  cluster.open-cluster-management.io/clusterset-
oc --context=my-hub label managedcluster my-spoke \
  cluster.open-cluster-management.io/clusterset-
oc --context=my-hub delete managedclusterset demo-cluster-set --ignore-not-found

# 9. Delete namespaces (control plane namespaces are labeled with the mesh identity)
for ctx in my-hub my-spoke; do
  for mesh in unsecure-mcm secure-mcm; do
    oc --context=${ctx} delete namespace \
      -l "mesh.open-cluster-management.io/mesh-name=${mesh}" --ignore-not-found
  done
done
oc --context=my-hub delete namespace unsecure-mcm-ns secure-mcm-ns \
  discovered-hub-ns --ignore-not-found
oc --context=my-spoke delete namespace discovered-spoke-ns --ignore-not-found

# 10. Remove the OSSM operator subscription, installplan, CSV, and CRDs on both clusters.
#     Use the fully-qualified subscription name: on ACM hubs the short name resolves to
#     ACM's subscriptions.apps.open-cluster-management.io and silently matches nothing.
#     The installplan must be deleted too — a leftover "Complete" plan makes a reinstalled
#     subscription skip CSV creation.
for CONTEXT in my-hub my-spoke; do
  oc --context=$CONTEXT delete subscriptions.operators.coreos.com servicemesh-operator3 \
    -n openshift-operators --ignore-not-found
  oc --context=$CONTEXT delete installplans.operators.coreos.com -n openshift-operators \
    --ignore-not-found
  CSV=$(oc --context=$CONTEXT get csv -n openshift-operators -o name 2>/dev/null \
    | grep servicemeshoperator3)
  [ -n "${CSV}" ] && oc --context=$CONTEXT delete ${CSV} -n openshift-operators
done

oc --context=my-hub get crd -o name \
  | grep -E 'sailoperator\.io|istio\.io' | xargs oc --context=my-hub delete --ignore-not-found 2>/dev/null
oc --context=my-spoke get crd -o name \
  | grep -E 'sailoperator\.io|istio\.io' | xargs oc --context=my-spoke delete --ignore-not-found 2>/dev/null

# 12. Remove the frontend ConsolePlugin
cd <openshift-servicemesh-plugin-repo>
make undeploy-plugin

# 12a. Remove the secure-mesh Kiali (section 6a). The PlacementBindings and
#      Policies go first — their pruneObjectBehavior strips what they created
#      on the clusters — then the leftovers directly (prune is async). Read
#      the control plane namespace before deleting the MCM CRs in step 13.
SECURE_CP_NS=$(oc --context=my-hub get multiclustermesh secure-mcm -n secure-mcm-ns \
  -o jsonpath='{.status.controlPlaneNamespace}')
oc --context=my-hub delete placementbinding -n secure-mcm-ns \
  binding-kiali-operator binding-kiali-secure-mesh binding-kiali-remote-hub binding-kiali-secret \
  --ignore-not-found
oc --context=my-hub delete policy -n secure-mcm-ns \
  policy-kiali-operator policy-kiali-secure-mesh policy-kiali-remote-hub policy-kiali-secret \
  --ignore-not-found
oc --context=my-hub delete placement kiali-home-placement kiali-remote-placement \
  -n secure-mcm-ns --ignore-not-found

# Belt and suspenders: CRs, cross-cluster secrets, operator, CRDs. The CRD
# sweep also removes the OSSMConsole CRD, so the plugin must be gone (step 12).
oc --context=my-spoke delete kiali kiali-secure-mesh -n $SECURE_CP_NS --ignore-not-found
oc --context=my-spoke delete secret kiali-multi-cluster-secret -n $SECURE_CP_NS --ignore-not-found
oc --context=my-hub delete kiali kiali-secure-mesh -n $SECURE_CP_NS --ignore-not-found
oc --context=my-hub delete secret kiali-hub-kubeconfig -n secure-mcm-ns --ignore-not-found
for CONTEXT in my-hub my-spoke; do
  oc --context=$CONTEXT delete subscriptions.operators.coreos.com kiali-ossm \
    -n openshift-operators --ignore-not-found
  CSV=$(oc --context=$CONTEXT get csv -n openshift-operators -o name 2>/dev/null | grep kiali-operator)
  [ -n "${CSV}" ] && oc --context=$CONTEXT delete ${CSV} -n openshift-operators
  oc --context=$CONTEXT get crd -o name | grep 'kiali\.io' \
    | xargs oc --context=$CONTEXT delete --ignore-not-found 2>/dev/null
done
# The "kiali" namespace is intentionally NOT deleted — it only holds dev
# imagestreams pushed by a separate Kiali dev install (see DEV-INSTALL.md).

# 13. Remove the backend controller
helm uninstall multicluster-mesh-addon -n multicluster-mesh-system --kube-context=my-hub 2>/dev/null || true
oc --context=my-hub delete namespace multicluster-mesh-system --ignore-not-found
```

[addon-user-guide]: https://github.com/stolostron/multicluster-mesh-addon/blob/main/docs/user-guide.md
[addon-istio-manual]: https://github.com/stolostron/multicluster-mesh-addon/blob/main/docs/istio-manual.md
