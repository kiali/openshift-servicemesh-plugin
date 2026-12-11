#!/usr/bin/env bash
#
# Automates the multi-cluster Fleet Service Mesh demo from DEMO-SETUP-MULTICLUSTER.md.
#
# Usage:
#   hack/fleet-mesh/setup-demo-multicluster.sh [options] install|uninstall
#
# Options:
#   --context-hub <ctx>           Hub kubeconfig context (default: my-hub)
#   --context-spoke <ctx>         Spoke kubeconfig context (default: my-spoke)
#   --spoke-name <name>           ACM ManagedCluster name (default: my-spoke)
#   --install-kiali <bool>        Install the secure-mesh Kiali via ACM policies — OLM
#                                 kiali-ossm operator + server CR on the spoke + headless
#                                 remote CR on the hub (default: true; install only)
#   --install-ossmc <targets>     hub, both, or none (default: both; install only; the hub
#                                 is always included — its console plugin provides the
#                                 Fleet Service Mesh perspective)
#   --install-mesh-hello <bool>   Deploy mesh-hello on hub/spoke (default: true; install only)
#   --enable-observability <bool> Enable secure-mcm metrics when mesh-hello is installed (default: false; install only)
#   --reduce-resources <bool>     Trim MCM istiod requests to 512Mi / 1 replica / no HPA
#                                 for resource-limited clusters (-rr <bool>; default: false; install only)
#   --manage-acm-install <bool>   true: install/remove ACM on hub; false: assume ACM exists (default: true)
#   --acm-channel <channel>       ACM operator channel (default: latest packagemanifest)
#   --kiali-repo <path>           Path to kiali repo (the OSSMConsole CR dev flow runs from its Makefile)
#   --mesh-addon-repo <path>      Path to multicluster-mesh-addon repo
#   --plugin-repo <path>          Path to openshift-servicemesh-plugin repo
#
# Notes:
#   - Istio is installed the way the multicluster-mesh-addon docs prescribe: ACM
#     policies on the hub (IstioCNI once per cluster; per-mesh Istio CR + east-west
#     gateway with hub templates resolving the control plane namespace, cluster name,
#     and network). No direct spoke access is needed for the Istio installation.
#   - --install-kiali / --install-ossmc / --install-mesh-hello / --enable-observability only affect install; uninstall always removes Kiali, OSSMC, mesh-hello, and mesh observability.
#   - The Kiali operator Subscription (deployed whenever Kiali or OSSMC is
#     requested) carries its env vars in spec.config.env: the ad-hoc image and
#     namespace gates for dev builds, and the CR-namespace wildcard. OLM
#     re-applies them on every Deployment re-render, so they survive operator
#     upgrades. Recreating the Subscription without the config is the only way
#     to lose them.
#   - Pass the same --manage-acm-install value on install and uninstall for a full round-trip.
#   - Spoke import/deregistration is always managed; only hub ACM install/removal is gated.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

HUB_CTX="${HUB_CTX:-my-hub}"
SPOKE_CTX="${SPOKE_CTX:-my-spoke}"
SPOKE_NAME="${SPOKE_NAME:-my-spoke}"
INSTALL_KIALI="${INSTALL_KIALI:-true}"
INSTALL_OSSMC="${INSTALL_OSSMC:-both}"
INSTALL_MESH_HELLO=true
ENABLE_OBSERVABILITY=false
REDUCE_RESOURCES=false
MANAGE_ACM_INSTALL=true
ACM_CHANNEL=""
PLUGIN_REPO="${PLUGIN_REPO:-$(cd "${SCRIPT_DIR}/../.." && pwd)}"
KIALI_REPO="${KIALI_REPO:-}"
MESH_ADDON_REPO="${MESH_ADDON_REPO:-}"

RECONCILE_TIMEOUT="${RECONCILE_TIMEOUT:-300}"
ACM_TIMEOUT="${ACM_TIMEOUT:-1800}"
TMP_DIR="/tmp/setup-demo-multicluster-$$"

CERT_MANAGER_VERSION="${CERT_MANAGER_VERSION:-v1.20.2}"
CERT_MANAGER_URL="https://github.com/cert-manager/cert-manager/releases/download/${CERT_MANAGER_VERSION}/cert-manager.yaml"

BACKEND_NAMESPACE="${BACKEND_NAMESPACE:-multicluster-mesh-system}"
BACKEND_IMAGE_NAME="${BACKEND_IMAGE_NAME:-multicluster-mesh-addon}"
BACKEND_IMAGE_TAG="${BACKEND_IMAGE_TAG:-dev}"
# The secure-mcm control plane namespace, which the controller derives and
# reports in status.controlPlaneNamespace. Empty means "resolve it from the
# mesh after reconciliation"; the observability phase needs it.
SECURE_CP_NAMESPACE="${SECURE_CP_NAMESPACE:-}"

COMMAND=""

# One Kiali instance observes the secure mesh only. The full CR (the actual
# Kiali server) lives on the spoke — the resource-light cluster — while the hub
# gets a headless remote CR (service account + viewer RBAC + OAuthClient
# redirect, no pod). All four Kiali ACM policies live in secure-mcm-ns.
KIALI_INSTANCE_NAME="kiali-secure-mesh"
KIALI_HUB_KUBECONFIG_SECRET="kiali-hub-kubeconfig"

info()  { echo "[INFO]  $(date '+%H:%M:%S') $*"; }
warn()  { echo "[WARN]  $(date '+%H:%M:%S') $*" >&2; }
error() { echo "[ERROR] $(date '+%H:%M:%S') $*" >&2; exit 1; }
die()   { error "$*"; }

oc_for_ctx() {
  local ctx=$1
  shift
  command oc --context="${ctx}" "$@"
}

oc_hub()   { oc_for_ctx "${HUB_CTX}" "$@"; }
oc_spoke() { oc_for_ctx "${SPOKE_CTX}" "$@"; }

wait_for() {
  local desc="$1"
  shift
  local timeout="$1"
  shift
  local interval=15
  local elapsed=0

  info "Waiting for: ${desc} (timeout: ${timeout}s)"
  while true; do
    if eval "$@" &>/dev/null; then
      info "OK: ${desc}"
      return 0
    fi
    elapsed=$((elapsed + interval))
    if [ "${elapsed}" -ge "${timeout}" ]; then
      error "TIMEOUT after ${timeout}s waiting for: ${desc}"
    fi
    echo "  ...still waiting (${elapsed}s elapsed)"
    sleep "${interval}"
  done
}

# Reads the auto-derived control plane namespace from mesh status. The controller
# derives it as istio-system-{meshName}-{SHA-256 prefix over "namespace/name"} and
# publishes it in status.controlPlaneNamespace.
read_control_plane_namespace() {
  local mesh_name=$1
  local mesh_namespace=$2

  oc_hub get multiclustermesh "${mesh_name}" -n "${mesh_namespace}" \
    -o jsonpath='{.status.controlPlaneNamespace}' 2>/dev/null || true
}

# Computes the same derivation the controller uses, for uninstall paths where the
# mesh CR (and its status) may already be gone. Mirrors GetControlPlaneNamespace()
# in the addon: mesh name truncated to 39 chars with trailing dashes trimmed, plus
# the first 10 hex chars of SHA-256("meshNamespace/meshName").
derive_control_plane_namespace() {
  local mesh_namespace=$1
  local mesh_name=$2
  local hash name_part

  hash=$(printf '%s/%s' "${mesh_namespace}" "${mesh_name}" | sha256sum | cut -c1-10)
  name_part=${mesh_name:0:39}
  while [[ "${name_part}" == *- ]]; do name_part="${name_part%-}"; done
  echo "istio-system-${name_part}-${hash}"
}

delete_subscriptions_matching() {
  local oc_fn=$1
  local label=$2
  local pattern=$3
  local ns name

  # Use the fully-qualified OLM resource name: on ACM hubs the short name
  # "subscription" resolves to ACM's subscriptions.apps.open-cluster-management.io,
  # which silently lists (and deletes) nothing.
  while read -r ns name; do
    [ -z "${name}" ] && continue
    info "Removing subscription ${name} in ${ns} on ${label}"
    "${oc_fn}" delete subscriptions.operators.coreos.com "${name}" -n "${ns}" --timeout=120s 2>/dev/null || true
  done < <("${oc_fn}" get subscriptions.operators.coreos.com -A --no-headers 2>/dev/null | grep -iE "${pattern}" | awk '{print $1, $2}' || true)
}

delete_installplans_matching() {
  local oc_fn=$1
  local label=$2
  local pattern=$3
  local ns name

  # A leftover "Complete" installplan makes a reinstalled subscription skip CSV
  # creation (OLM sees the plan as already applied), so plans must go too.
  while read -r ns name; do
    [ -z "${name}" ] && continue
    info "Removing installplan ${name} in ${ns} on ${label}"
    "${oc_fn}" delete installplans.operators.coreos.com "${name}" -n "${ns}" --timeout=120s 2>/dev/null || true
  done < <("${oc_fn}" get installplans.operators.coreos.com -A --no-headers 2>/dev/null | grep -iE "${pattern}" | awk '{print $1, $2}' || true)
}

delete_csvs_matching() {
  local oc_fn=$1
  local label=$2
  local pattern=$3
  local timeout=${4:-300}
  local elapsed=0
  local ns name count

  while [ "${elapsed}" -lt "${timeout}" ]; do
    count=$("${oc_fn}" get csv -A --no-headers 2>/dev/null | grep -ciE "${pattern}" || echo 0)
    count=${count//[^0-9]/}
    [ -z "${count}" ] && count=0
    if [ "${count}" -eq 0 ]; then
      info "[ok] No CSVs matching '${pattern}' on ${label}"
      return 0
    fi
    while read -r ns name; do
      [ -z "${name}" ] && continue
      info "Removing CSV ${name} in ${ns} on ${label}"
      "${oc_fn}" delete csv "${name}" -n "${ns}" --timeout=120s 2>/dev/null || true
    done < <("${oc_fn}" get csv -A --no-headers 2>/dev/null | grep -iE "${pattern}" | awk '{print $1, $2}' || true)
    sleep 5
    elapsed=$((elapsed + 5))
  done
  warn "${label}: CSVs matching '${pattern}' still present after ${timeout}s"
}

delete_crds_matching() {
  local oc_fn=$1
  local label=$2
  local pattern=$3
  local timeout=${4:-300}
  local elapsed=0
  local crd crds remaining

  while [ "${elapsed}" -lt "${timeout}" ]; do
    crds=$("${oc_fn}" get crd -o name 2>/dev/null | grep -E "${pattern}" || true)
    if [ -z "${crds}" ]; then
      info "[ok] No CRDs matching '${pattern}' on ${label}"
      return 0
    fi
    while read -r crd; do
      [ -z "${crd}" ] && continue
      "${oc_fn}" patch "${crd}" -p '{"metadata":{"finalizers":[]}}' --type=merge 2>/dev/null || true
      "${oc_fn}" delete "${crd}" --timeout=60s 2>/dev/null || true
    done <<< "${crds}"
    sleep 5
    elapsed=$((elapsed + 5))
  done
  remaining=$("${oc_fn}" get crd -o name 2>/dev/null | grep -E "${pattern}" | wc -l | tr -d ' ' || echo 0)
  if [ "${remaining}" -gt 0 ]; then
    warn "${label}: ${remaining} CRD(s) matching '${pattern}' still present after ${timeout}s"
  fi
}

verify_operator_cleanup() {
  local oc_fn=$1
  local label=$2
  local csv_pattern=$3
  local crd_pattern=$4

  if "${oc_fn}" get csv -A 2>/dev/null | grep -qiE "${csv_pattern}"; then
    warn "${label}: CSVs still present:"
    "${oc_fn}" get csv -A 2>/dev/null | grep -iE "${csv_pattern}" || true
  fi
  if "${oc_fn}" get crd 2>/dev/null | grep -qE "${crd_pattern}"; then
    warn "${label}: CRDs still present:"
    "${oc_fn}" get crd 2>/dev/null | grep -E "${crd_pattern}" || true
  fi
}

resolve_repos() {
  if [ -z "${KIALI_REPO}" ]; then
    local candidate
    for candidate in \
      "${PLUGIN_REPO}/../kiali" \
      "${HOME}/source/kiali"; do
      if [ -f "${candidate}/Makefile" ]; then
        KIALI_REPO="${candidate}"
        break
      fi
    done
  fi

  if [ -z "${MESH_ADDON_REPO}" ]; then
    local candidate
    for candidate in \
      "${PLUGIN_REPO}/../multicluster-mesh-addon" \
      "${PLUGIN_REPO}/../../stolostron/multicluster-mesh-addon" \
      "${HOME}/source/stolostron/multicluster-mesh-addon"; do
      if [ -f "${candidate}/chart/Chart.yaml" ]; then
        MESH_ADDON_REPO="${candidate}"
        break
      fi
    done
  fi
}

validate_install_targets() {
  # OSSMC is never installed on the spoke alone: the hub console plugin is
  # what provides the Fleet Service Mesh perspective, so OSSMC must always
  # include the hub.
  local setting=$1
  case "${setting}" in
    none|hub|both) ;;
    spoke) error "Invalid target 'spoke'. OSSMC must include the hub — the Fleet Service Mesh perspective needs the hub console plugin. Use hub, both, or none." ;;
    *) error "Invalid target '${setting}'. Use hub, both, or none." ;;
  esac
}

cluster_selected() {
  local cluster=$1
  local setting=$2
  case "${setting}" in
    none) return 1 ;;
    both) return 0 ;;
    hub)  [ "${cluster}" = "hub" ] ;;
    spoke) [ "${cluster}" = "spoke" ] ;;
  esac
}

needs_ossmc_on() {
  local cluster=$1
  cluster_selected "${cluster}" "${INSTALL_OSSMC}"
}

usage() {
  cat <<'USAGE'
Automates the multi-cluster Fleet Service Mesh demo (DEMO-SETUP-MULTICLUSTER.md).

Usage: setup-demo-multicluster.sh [options] install|uninstall

Options:
  --context-hub <ctx>           Hub kubeconfig context (default: my-hub)
  --context-spoke <ctx>         Spoke kubeconfig context (default: my-spoke)
  --spoke-name <name>           ACM ManagedCluster name (default: my-spoke)
  --install-kiali <bool>        Install the secure-mesh Kiali via ACM policies — OLM
                                kiali-ossm operator + server CR on the spoke + headless
                                remote CR on the hub (default: true; install only)
  --install-ossmc <targets>     hub, both, or none (default: both; install only; the hub
                                is always included — its console plugin provides the
                                Fleet Service Mesh perspective)
  --install-mesh-hello <bool>   Deploy mesh-hello on hub/spoke (default: true; install only)
  --enable-observability <bool> Enable secure-mcm metrics when mesh-hello is installed (default: false; install only)
  --reduce-resources <bool>     Trim MCM istiod requests to 512Mi / 1 replica / no HPA
                                for resource-limited clusters; -rr <bool> shorthand
                                (default: false; install only)
  --manage-acm-install <bool>   true: install/remove ACM on hub; false: assume ACM exists (default: true)
  --acm-channel <channel>       ACM operator channel (default: latest)
  --kiali-repo <path>           Path to kiali repo (the OSSMConsole CR dev flow runs from its Makefile)
  --mesh-addon-repo <path>      Path to multicluster-mesh-addon repo
  --plugin-repo <path>          Path to openshift-servicemesh-plugin repo
  -h, --help                    Show this help

Commands:
  install     Create all demo resources
  uninstall   Remove demo resources (reverse order)
USAGE
  exit 0
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "${1}" in
      --context-hub) HUB_CTX="${2:?'--context-hub requires a value'}"; shift 2 ;;
      --context-spoke) SPOKE_CTX="${2:?'--context-spoke requires a value'}"; shift 2 ;;
      --spoke-name) SPOKE_NAME="${2:?'--spoke-name requires a value'}"; shift 2 ;;
      --install-kiali)
        case "${2,,}" in
          true|false) INSTALL_KIALI="${2,,}"; shift 2 ;;
          *) error "--install-kiali requires true or false" ;;
        esac
        ;;
      --install-ossmc) INSTALL_OSSMC="${2:?'--install-ossmc requires a value'}"; shift 2 ;;
      --install-mesh-hello)
        case "${2,,}" in
          true|false) INSTALL_MESH_HELLO="${2,,}"; shift 2 ;;
          *) error "--install-mesh-hello requires true or false" ;;
        esac
        ;;
      --enable-observability)
        case "${2,,}" in
          true|false) ENABLE_OBSERVABILITY="${2,,}"; shift 2 ;;
          *) error "--enable-observability requires true or false" ;;
        esac
        ;;
      --reduce-resources|-rr)
        [ $# -ge 2 ] || error "--reduce-resources requires true or false"
        case "${2,,}" in
          true|false) REDUCE_RESOURCES="${2,,}"; shift 2 ;;
          *) error "--reduce-resources requires true or false (got: ${2})" ;;
        esac
        ;;
      --manage-acm-install)
        case "${2,,}" in
          true|false) MANAGE_ACM_INSTALL="${2,,}"; shift 2 ;;
          *) error "--manage-acm-install requires true or false" ;;
        esac
        ;;
      --acm-channel) ACM_CHANNEL="${2:?'--acm-channel requires a value'}"; shift 2 ;;
      --kiali-repo) KIALI_REPO="${2:?'--kiali-repo requires a value'}"; shift 2 ;;
      --mesh-addon-repo) MESH_ADDON_REPO="${2:?'--mesh-addon-repo requires a value'}"; shift 2 ;;
      --plugin-repo) PLUGIN_REPO="${2:?'--plugin-repo requires a value'}"; shift 2 ;;
      -h|--help) usage ;;
      install|uninstall) COMMAND="${1}"; shift ;;
      *) error "Unknown option: ${1}. Run with --help for usage." ;;
    esac
  done

  [ -n "${COMMAND}" ] || error "No command specified. Use 'install' or 'uninstall'."

  validate_install_targets "${INSTALL_OSSMC}"
}

verify_tools() {
  local tool
  for tool in oc podman jq make helm go node envsubst; do
    command -v "${tool}" &>/dev/null || error "Required command not found: ${tool}"
  done
}

verify_context() {
  local ctx=$1
  local label=$2
  oc_for_ctx "${ctx}" whoami --show-server &>/dev/null || \
    error "Cannot reach ${label} cluster (context: ${ctx}). Run 'oc login' first."
  info "${label}: logged in as $(oc_for_ctx "${ctx}" whoami) on $(oc_for_ctx "${ctx}" whoami --show-server)"
}

demo_already_installed() {
  oc_hub get multiclustermesh secure-mcm -n secure-mcm-ns &>/dev/null && \
    oc_hub get multiclustermesh unsecure-mcm -n unsecure-mcm-ns &>/dev/null && \
    oc_hub get placement secure-demo-placement -n secure-mcm-ns &>/dev/null && \
    oc_hub get placement unsecure-demo-placement -n unsecure-mcm-ns &>/dev/null
}

verify_mesh_clean() {
  local oc_fn=$1
  local label=$2

  if demo_already_installed; then
    info "[ok] Demo MCMs already present on hub; skipping mesh-clean check (${label})"
    return 0
  fi

  if "${oc_fn}" get csv --all-namespaces 2>/dev/null | grep -qi servicemesh; then
    error "${label}: servicemesh operator CSV already present. Clean cluster before install."
  fi
  if "${oc_fn}" get crd 2>/dev/null | grep -qE 'sailoperator|istio'; then
    error "${label}: OSSM/istio CRDs already present. Clean cluster before install."
  fi
  return 0
}

mch_phase() {
  oc_hub get mch multiclusterhub -n open-cluster-management \
    -o jsonpath='{.status.phase}' 2>/dev/null || true
}

verify_acm_running() {
  local phase
  phase="$(mch_phase)"
  if [ "${phase}" != "Running" ]; then
    error "ACM MultiClusterHub is not Running (phase: ${phase:-not found}). Install ACM or use --manage-acm-install true."
  fi
  wait_for "local-cluster available" 300 \
    "oc_hub get managedcluster local-cluster -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}' | grep -q 'ManagedClusterConditionAvailable=True'"
  info "[ok] ACM is Running and local-cluster is available"
}

wait_for_local_cluster() {
  wait_for "local-cluster available" 300 \
    "oc_hub get managedcluster local-cluster -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}' | grep -q 'ManagedClusterConditionAvailable=True'"
}

install_acm_hub() {
  local phase
  phase="$(mch_phase)"

  if [ "${phase}" = "Running" ]; then
    info "[ok] ACM already installed, skipping"
    wait_for_local_cluster
    return 0
  fi

  if [ -n "${phase}" ] && [ "${phase}" != "NotFound" ]; then
    info "MultiClusterHub phase is '${phase}', waiting for Running..."
    wait_for "MultiClusterHub Running" "${ACM_TIMEOUT}" \
      "[ \"\$(oc_hub get mch multiclusterhub -n open-cluster-management -o jsonpath='{.status.phase}')\" = 'Running' ]"
    wait_for_local_cluster
    return 0
  fi

  info "=== Installing ACM on hub ==="

  local channel="${ACM_CHANNEL}"
  if [ -z "${channel}" ]; then
    channel=$(oc_hub get packagemanifest advanced-cluster-management \
      -n openshift-marketplace \
      -o jsonpath='{.status.channels[*].name}' | \
      tr ' ' '\n' | sort -V | tail -1)
  fi
  info "Using ACM channel: ${channel}"

  oc_hub create namespace open-cluster-management 2>/dev/null || true

  oc_hub apply -f - <<'EOF'
apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata:
  name: open-cluster-management
  namespace: open-cluster-management
spec:
  targetNamespaces:
  - open-cluster-management
EOF

  oc_hub apply -f - <<EOF
apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata:
  name: acm-operator-subscription
  namespace: open-cluster-management
spec:
  sourceNamespace: openshift-marketplace
  source: redhat-operators
  channel: ${channel}
  installPlanApproval: Automatic
  name: advanced-cluster-management
EOF

  wait_for "MCH CRD established" "${ACM_TIMEOUT}" \
    "oc_hub get crd multiclusterhubs.operator.open-cluster-management.io"

  wait_for "MCH operator pod ready" "${ACM_TIMEOUT}" \
    "oc_hub wait pod -l name=multiclusterhub-operator -n open-cluster-management --for=condition=Ready --timeout=10s"

  oc_hub apply -f - <<'EOF'
apiVersion: operator.open-cluster-management.io/v1
kind: MultiClusterHub
metadata:
  name: multiclusterhub
  namespace: open-cluster-management
spec: {}
EOF

  wait_for "MultiClusterHub Running" "${ACM_TIMEOUT}" \
    "[ \"\$(oc_hub get mch multiclusterhub -n open-cluster-management -o jsonpath='{.status.phase}')\" = 'Running' ]"
  wait_for_local_cluster
  info "[ok] ACM installed"
}

ensure_cluster_image_registry() {
  local ctx=$1
  local cluster=$2

  if oc_for_ctx "${ctx}" get image.config.openshift.io/cluster \
    -o jsonpath='{.status.externalRegistryHostnames[0]}' 2>/dev/null | grep -q '.'; then
    return 0
  fi

  info "Patching image registry on ${cluster} to expose external route..."
  oc_for_ctx "${ctx}" patch configs.imageregistry.operator.openshift.io/cluster \
    --type merge -p '{"spec":{"defaultRoute":true}}'

  wait_for "external registry hostname on ${cluster}" 300 \
    "oc_for_ctx \"${ctx}\" get image.config.openshift.io/cluster -o jsonpath='{.status.externalRegistryHostnames[0]}' | grep -q ."
}

podman_login_cluster() {
  local ctx=$1
  local cluster=$2
  local registry

  ensure_cluster_image_registry "${ctx}" "${cluster}"

  registry=$(oc_for_ctx "${ctx}" get image.config.openshift.io/cluster \
    -o jsonpath='{.status.externalRegistryHostnames[0]}')
  [ -n "${registry}" ] || error "Cannot determine external registry hostname on ${cluster}"

  podman login --tls-verify=false \
    -u "$(oc_for_ctx "${ctx}" whoami | tr -d ':')" \
    -p "$(oc_for_ctx "${ctx}" whoami -t)" \
    "${registry}"
  info "[ok] Logged into image registry on ${cluster} (${registry})"
}

ensure_image_registry() {
  info "=== Ensuring hub image registry is exposed ==="
  if oc_hub get image.config.openshift.io/cluster \
    -o jsonpath='{.status.externalRegistryHostnames[0]}' 2>/dev/null | grep -q '.'; then
    info "[ok] Image registry external route already available"
    return 0
  fi

  ensure_cluster_image_registry "${HUB_CTX}" hub
  info "[ok] Image registry external route available"
}

spoke_is_joined() {
  oc_hub get managedcluster "${SPOKE_NAME}" -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}' 2>/dev/null | \
    grep -q 'ManagedClusterJoined=True' && \
  oc_hub get managedcluster "${SPOKE_NAME}" -o jsonpath='{range .status.conditions[*]}{.type}={.status} {end}' 2>/dev/null | \
    grep -q 'ManagedClusterConditionAvailable=True'
}

import_spoke() {
  if spoke_is_joined; then
    info "[ok] Spoke ${SPOKE_NAME} already joined and available, skipping import"
    return 0
  fi

  info "=== Importing spoke ${SPOKE_NAME} into ACM ==="
  mkdir -p "${TMP_DIR}"

  oc_hub apply -f - <<EOF
apiVersion: cluster.open-cluster-management.io/v1
kind: ManagedCluster
metadata:
  name: ${SPOKE_NAME}
  labels:
    cloud: auto-detect
    vendor: auto-detect
spec:
  hubAcceptsClient: true
  leaseDurationSeconds: 60
EOF

  oc config view --context="${SPOKE_CTX}" --minify --flatten \
    > "${TMP_DIR}/spoke-kubeconfig.yaml"

  oc_hub create secret generic auto-import-secret \
    -n "${SPOKE_NAME}" \
    --from-file=kubeconfig="${TMP_DIR}/spoke-kubeconfig.yaml" 2>/dev/null || \
    oc_hub create secret generic auto-import-secret \
      -n "${SPOKE_NAME}" \
      --from-file=kubeconfig="${TMP_DIR}/spoke-kubeconfig.yaml" --dry-run=client -o yaml | oc_hub apply -f -

  oc_hub apply -f - <<EOF
apiVersion: agent.open-cluster-management.io/v1
kind: KlusterletAddonConfig
metadata:
  name: ${SPOKE_NAME}
  namespace: ${SPOKE_NAME}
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

  wait_for "spoke ${SPOKE_NAME} joined and available" 300 \
    "spoke_is_joined"

  rm -f "${TMP_DIR}/spoke-kubeconfig.yaml"
  info "[ok] Spoke ${SPOKE_NAME} imported"
}

install_cert_manager() {
  local cm_available
  cm_available=$(oc_hub get deployment cert-manager -n cert-manager \
    -o jsonpath='{.status.availableReplicas}' 2>/dev/null || true)
  if [ "${cm_available:-0}" -ge 1 ]; then
    info "[ok] cert-manager already installed, skipping"
    return 0
  fi

  info "=== Installing cert-manager ${CERT_MANAGER_VERSION} ==="
  oc_hub apply -f "${CERT_MANAGER_URL}" || die "Failed to install cert-manager"
  oc_hub rollout status deployment/cert-manager -n cert-manager --timeout=120s \
    || die "cert-manager did not become ready"
  oc_hub rollout status deployment/cert-manager-cainjector -n cert-manager --timeout=120s \
    || die "cert-manager-cainjector did not become ready"
  oc_hub rollout status deployment/cert-manager-webhook -n cert-manager --timeout=120s \
    || die "cert-manager-webhook did not become ready"

  info "Waiting for cert-manager webhook TLS to be provisioned..."
  local elapsed=0
  until oc_hub apply --dry-run=server -f - <<'PROBE' &>/dev/null 2>&1
apiVersion: cert-manager.io/v1
kind: Issuer
metadata:
  name: webhook-probe
  namespace: cert-manager
spec:
  selfSigned: {}
PROBE
  do
    if [ "${elapsed}" -ge 180 ]; then
      die "cert-manager webhook not ready after 180s"
    fi
    sleep 5
    elapsed=$((elapsed + 5))
  done
  info "[ok] cert-manager installed"
}

install_backend_controller() {
  local backend_available
  backend_available=$(oc_hub get deployment multicluster-mesh-controller \
    -n "${BACKEND_NAMESPACE}" \
    -o jsonpath='{.status.availableReplicas}' 2>/dev/null || true)
  if [ "${backend_available:-0}" -ge 1 ]; then
    info "[ok] Backend controller already running, skipping build/deploy"
    return 0
  fi

  [ -n "${MESH_ADDON_REPO}" ] && [ -f "${MESH_ADDON_REPO}/chart/Chart.yaml" ] || \
    error "multicluster-mesh-addon repo not found. Pass --mesh-addon-repo."

  info "=== Building and deploying backend controller ==="

  local registry internal_registry
  registry=$(oc_hub get image.config.openshift.io/cluster \
    -o jsonpath='{.status.externalRegistryHostnames[0]}')
  internal_registry="image-registry.openshift-image-registry.svc:5000"

  podman login --tls-verify=false \
    -u "$(oc_hub whoami | tr -d ':')" \
    -p "$(oc_hub whoami -t)" \
    "${registry}"

  oc_hub create namespace "${BACKEND_NAMESPACE}" \
    --dry-run=client -o yaml | oc_hub apply -f -

  (
    cd "${MESH_ADDON_REPO}"
    make images "IMG=${registry}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}"
  )

  podman push --tls-verify=false \
    "${registry}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}:${BACKEND_IMAGE_TAG}"

  local pull_secret="${BACKEND_IMAGE_NAME}-pull-secret"
  local pull_secret_file="${TMP_DIR}/${pull_secret}.json"
  mkdir -p "${TMP_DIR}"

  # Use an explicit registry credential because the addon chart does not
  # expose imagePullSecrets; the Deployment must be patched after Helm
  # creates it.
  oc_hub registry login --registry="${internal_registry}" \
    --namespace="${BACKEND_NAMESPACE}" --to="${pull_secret_file}"
  oc_hub create secret generic "${pull_secret}" -n "${BACKEND_NAMESPACE}" \
    --from-file=.dockerconfigjson="${pull_secret_file}" \
    --type=kubernetes.io/dockerconfigjson \
    --dry-run=client -o yaml | oc_hub apply -f -

  # Do not use Helm's --wait here: the pod template needs the explicit
  # registry credential below before the controller can start.
  helm upgrade --install "${BACKEND_IMAGE_NAME}" "${MESH_ADDON_REPO}/chart/" \
    --kube-context="${HUB_CTX}" \
    --create-namespace \
    --namespace "${BACKEND_NAMESPACE}" \
    --set "image.repository=${internal_registry}/${BACKEND_NAMESPACE}/${BACKEND_IMAGE_NAME}" \
    --set "image.tag=${BACKEND_IMAGE_TAG}"

  oc_hub patch deployment/multicluster-mesh-controller -n "${BACKEND_NAMESPACE}" \
    --type=merge \
    -p "{\"spec\":{\"template\":{\"spec\":{\"imagePullSecrets\":[{\"name\":\"${pull_secret}\"}]}}}}"

  oc_hub rollout status deployment/multicluster-mesh-controller \
    -n "${BACKEND_NAMESPACE}" --timeout=120s
  info "[ok] Backend controller deployed"
}

install_ossmc_on_cluster() {
  local ctx=$1
  local cluster=$2

  if ! needs_ossmc_on "${cluster}"; then
    return 0
  fi

  [ -n "${KIALI_REPO}" ] && [ -f "${KIALI_REPO}/Makefile" ] || \
    error "kiali repo not found (the OSSMConsole CR dev flow runs from it). Pass --kiali-repo."

  info "=== Installing OSSMC plugin on ${cluster} (context: ${ctx}) ==="
  oc config use-context "${ctx}"
  podman_login_cluster "${ctx}" "${cluster}"

  [ -d "${PLUGIN_REPO}" ] || error "plugin repo not found: ${PLUGIN_REPO}"
  (
    cd "${PLUGIN_REPO}"
    make cluster-push
  )

  (
    cd "${KIALI_REPO}"
    make ossmconsole-create
  )
  wait_for "OSSMConsole deployment on ${cluster}" 600 \
    "oc_for_ctx \"${ctx}\" rollout status deployment/ossmconsole -n ossmconsole --timeout=10s"

  info "[ok] OSSMC installed on ${cluster}"
}

install_ossmc() {
  if [ "${INSTALL_OSSMC}" = "none" ]; then
    return 0
  fi

  resolve_repos
  if needs_ossmc_on hub; then
    install_ossmc_on_cluster "${HUB_CTX}" hub
  fi
  if needs_ossmc_on spoke; then
    install_ossmc_on_cluster "${SPOKE_CTX}" spoke
  fi
}

# ---------------------------------------------------------------------------
# Kiali for the secure mesh — ACM-policy-distributed, spoke home + hub remote
#
# Four ConfigurationPolicies in secure-mcm-ns distribute everything; the only
# direct oc commands are the ones a policy genuinely cannot do: creating the
# Placements/Policies/PlacementBindings themselves (all hub objects, like the
# Istio policies), minting the hub service-account token (a TokenRequest API
# call, not an object), and pre-computing the spoke route host for the
# redirect URI (hub templates cannot read a managed cluster's routes).
# ---------------------------------------------------------------------------

needs_kiali_or_ossmc() {
  [ "${INSTALL_KIALI}" = true ] || [ "${INSTALL_OSSMC}" != "none" ]
}

wait_for_placement() {
  local placement=$1
  local expected=$2

  local elapsed=0 selected decided
  while true; do
    selected=$(oc_hub get placement "${placement}" -n secure-mcm-ns \
      -o jsonpath='{.status.numberOfSelectedClusters}' 2>/dev/null || true)
    decided=$(oc_hub get placementdecision -n secure-mcm-ns \
      -l cluster.open-cluster-management.io/placement="${placement}" \
      -o jsonpath='{range .items[*].status.decisions[*]}{.clusterName}{"\n"}{end}' 2>/dev/null \
      | sed '/^$/d' | sort -u | paste -sd, -) || decided=''
    if [ "${selected}" = 1 ] && [ "${decided}" = "${expected}" ]; then
      info "[ok] secure-mcm-ns/${placement} selected ${expected}"
      return 0
    fi
    if [ "${elapsed}" -ge 120 ]; then
      oc_hub describe placement "${placement}" -n secure-mcm-ns || true
      die "Placement ${placement} did not select ${expected}"
    fi
    sleep 5
    elapsed=$((elapsed + 5))
  done
}

install_kiali_placements() {
  if [ "${INSTALL_KIALI}" != true ]; then
    return 0
  fi

  info "=== Creating Kiali Placements in secure-mcm-ns ==="
  oc_hub apply -f - <<EOF
apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
metadata:
  name: kiali-home-placement
  namespace: secure-mcm-ns
spec:
  clusterSets:
  - demo-cluster-set
  # The single Kiali server belongs on the spoke: the hub already carries ACM,
  # observability, and three istiods.
  predicates:
  - requiredClusterSelector:
      labelSelector:
        matchLabels:
          name: ${SPOKE_NAME}
  # Tolerate the OCM health taints so a temporary cluster outage does not evict
  # the cluster from the decisions. See stolostron/multicluster-mesh-addon#291.
  tolerations:
  - key: cluster.open-cluster-management.io/unreachable
    operator: Exists
  - key: cluster.open-cluster-management.io/unavailable
    operator: Exists
---
apiVersion: cluster.open-cluster-management.io/v1beta1
kind: Placement
metadata:
  name: kiali-remote-placement
  namespace: secure-mcm-ns
spec:
  clusterSets:
  - demo-cluster-set
  # The hub gets only the headless remote CR — service account, viewer RBAC,
  # and the OAuthClient redirect — never a Kiali server pod.
  predicates:
  - requiredClusterSelector:
      labelSelector:
        matchLabels:
          local-cluster: "true"
  tolerations:
  - key: cluster.open-cluster-management.io/unreachable
    operator: Exists
  - key: cluster.open-cluster-management.io/unavailable
    operator: Exists
EOF

  wait_for_placement kiali-home-placement "${SPOKE_NAME}"
  wait_for_placement kiali-remote-placement local-cluster
}

install_kiali_operator() {
  if ! needs_kiali_or_ossmc; then
    info "=== Skipping Kiali operator (--install-kiali false and no OSSMC) ==="
    return 0
  fi

  info "=== Creating Kiali operator policy (kiali-ossm Subscription on both clusters) ==="
  oc_hub apply -n secure-mcm-ns -f - <<EOF
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-kiali-operator
spec:
  remediationAction: enforce
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: kiali-operator-subscription
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: operators.coreos.com/v1alpha1
                kind: Subscription
                metadata:
                  name: kiali-ossm
                  namespace: openshift-operators
                spec:
                  channel: stable
                  name: kiali-ossm
                  source: redhat-operators
                  sourceNamespace: openshift-marketplace
                  installPlanApproval: Automatic
                  config:
                    env:
                    - name: ALLOW_AD_HOC_OSSMCONSOLE_IMAGE
                      value: "true"
                    - name: ALLOW_AD_HOC_KIALI_IMAGE
                      value: "true"
                    - name: ALLOW_AD_HOC_KIALI_NAMESPACE
                      value: "true"
                    - name: KIALI_CR_ALLOWED_NAMESPACES
                      value: "**"
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: binding-kiali-operator
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  # The mesh Placement covers both clusters: the hub needs the operator anyway
  # to reconcile the headless CR.
  name: secure-demo-placement
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-kiali-operator
EOF

  local oc_fn csv_name
  for oc_fn in oc_hub oc_spoke; do
    wait_for "Kiali operator CSV on $(${oc_fn} config current-context 2>/dev/null || echo cluster)" 600 \
      "${oc_fn} get csv -n openshift-operators 2>/dev/null | grep -q kiali-operator"
    csv_name=$(${oc_fn} get csv -n openshift-operators -o name 2>/dev/null | grep kiali-operator | head -1 || true)
    ${oc_fn} wait "${csv_name}" -n openshift-operators \
      --for=jsonpath='{.status.phase}'=Succeeded --timeout=600s
  done
  info "[ok] Kiali operator ready on both clusters"
}

install_kiali_secure_mesh() {
  if [ "${INSTALL_KIALI}" != true ]; then
    return 0
  fi

  info "=== Creating Kiali server policy (full CR on the spoke) ==="
  oc_hub apply -n secure-mcm-ns -f - <<EOF
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-kiali-secure-mesh
spec:
  remediationAction: enforce
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: kiali-secure-mesh-cr
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: kiali.io/v1alpha1
                kind: Kiali
                metadata:
                  name: ${KIALI_INSTANCE_NAME}
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                spec:
                  auth:
                    strategy: openshift
                    openshift:
                      # Non-impersonation flow: the server calls the remote
                      # hub with the token mounted from
                      # kiali-multi-cluster-secret; CWA below gives that
                      # service account viewer access cluster-wide.
                      impersonation:
                        enabled: false
                  deployment:
                    # Explicit so the service account, service, route, and
                    # OAuthClient all derive from the instance name.
                    instance_name: ${KIALI_INSTANCE_NAME}
                    namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                    # Per-namespace remote RBAC derived from discovery
                    # selectors is a dev-operator-only feature; production
                    # covers the remote view via cluster-wide viewer RBAC.
                    # No manual remote RoleBindings.
                    cluster_wide_access: true
                    # Kiali's UI scope stays the secure mesh even with CWA.
                    # The control plane and test-app namespaces share names on
                    # both clusters, so one selector list serves home and
                    # remote (mirrors the istiod discoverySelectors — see
                    # install_mesh_istio_policy).
                    discovery_selectors:
                      default:
                      - matchExpressions:
                        - key: kubernetes.io/metadata.name
                          operator: In
                          values:
                          - '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                          - secure-mcm-testapp
                  external_services:
                    # enable-mesh-observability.sh patches the hub
                    # Observatorium URL into this slot; the empty map marks
                    # it and musthave tolerates the added fields.
                    prometheus: {}
                    grafana:
                      enabled: false
                  kubernetes_config:
                    # Must equal the Istio multiCluster.clusterName so mesh
                    # identities and metrics line up across clusters.
                    cluster_name: '{{hub .ManagedClusterName hub}}'
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: binding-kiali-secure-mesh
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: kiali-home-placement
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-kiali-secure-mesh
EOF

  wait_for "spoke Kiali CR ${KIALI_INSTANCE_NAME} Successful" 600 \
    "oc_spoke get kiali ${KIALI_INSTANCE_NAME} -n ${SECURE_CP_NAMESPACE} -o jsonpath='{.status.conditions[?(@.type==\"Successful\")].status}' 2>/dev/null | grep -q True"
  wait_for "spoke Kiali route" 300 \
    "[ -n \"\$(oc_spoke get route ${KIALI_INSTANCE_NAME} -n ${SECURE_CP_NAMESPACE} -o jsonpath='{.spec.host}')\" ]"
  info "[ok] Kiali server running on the spoke"
}

install_kiali_remote_hub() {
  if [ "${INSTALL_KIALI}" != true ]; then
    return 0
  fi

  # The headless CR's OAuthClient must redirect the hub's login flow back to
  # the spoke Kiali. Hub templates cannot read a managed cluster's routes, so
  # the route host is read directly here (pre-computed deterministic host as
  # the fallback) and interpolated into the policy.
  local route_host spoke_apps_domain
  route_host=$(oc_spoke get route "${KIALI_INSTANCE_NAME}" -n "${SECURE_CP_NAMESPACE}" \
    -o jsonpath='{.spec.host}' 2>/dev/null || true)
  if [ -z "${route_host}" ]; then
    spoke_apps_domain=$(oc_for_ctx "${SPOKE_CTX}" get ingresscontroller default \
      -n openshift-ingress-operator -o jsonpath='{.status.domain}' 2>/dev/null || true)
    route_host="${KIALI_INSTANCE_NAME}-${SECURE_CP_NAMESPACE}.${spoke_apps_domain}"
  fi
  local redirect_uri="https://${route_host}/api/auth/callback/local-cluster"

  info "=== Creating Kiali remote policy (headless CR on the hub; redirect: ${redirect_uri}) ==="
  oc_hub apply -n secure-mcm-ns -f - <<EOF
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-kiali-remote-hub
spec:
  remediationAction: enforce
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: kiali-remote-hub-cr
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: kiali.io/v1alpha1
                kind: Kiali
                metadata:
                  name: ${KIALI_INSTANCE_NAME}
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                spec:
                  auth:
                    strategy: openshift
                    openshift:
                      impersonation:
                        enabled: false
                      # Required for a remote-resources-only CR with openshift
                      # auth: the operator creates the hub OAuthClient that
                      # sends the login handshake back to the spoke Kiali.
                      redirect_uris:
                      - ${redirect_uri}
                  deployment:
                    instance_name: ${KIALI_INSTANCE_NAME}
                    namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                    # Headless: service account + cluster-wide viewer RBAC +
                    # OAuthClient only — no server pod or route.
                    remote_cluster_resources_only: true
                    cluster_wide_access: true
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: binding-kiali-remote-hub
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: kiali-remote-placement
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-kiali-remote-hub
EOF

  wait_for "hub Kiali CR ${KIALI_INSTANCE_NAME} Successful" 600 \
    "oc_hub get kiali ${KIALI_INSTANCE_NAME} -n ${SECURE_CP_NAMESPACE} -o jsonpath='{.status.conditions[?(@.type==\"Successful\")].status}' 2>/dev/null | grep -q True"
  info "[ok] Kiali remote resources created on the hub"
}

install_kiali_cross_cluster_secret() {
  if [ "${INSTALL_KIALI}" != true ]; then
    return 0
  fi

  info "=== Minting hub token and creating the spoke multi-cluster secret ==="

  # The headless CR provisions <instance>-service-account on the hub; wait for
  # it, then mint a long-lived TokenRequest token (re-minted on every install
  # run — demo clusters live days-to-weeks, not years).
  local sa_name="${KIALI_INSTANCE_NAME}-service-account"
  wait_for "hub service account ${sa_name}" 300 \
    "oc_hub get sa ${sa_name} -n ${SECURE_CP_NAMESPACE} &>/dev/null"

  local token hub_server hub_ca_data
  token=$(oc_hub create token "${sa_name}" -n "${SECURE_CP_NAMESPACE}" --duration=8760h)
  hub_server=$(oc_hub config view --minify -o jsonpath='{.clusters[0].cluster.server}')
  hub_ca_data=$(oc_hub config view --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' 2>/dev/null || true)
  if [ -z "${hub_ca_data}" ]; then
    # Login kubeconfigs created with --insecure carry no CA data; without one
    # the Kiali server cannot verify the hub API server and crash-loops on
    # "x509: certificate signed by unknown authority". The cluster root CA
    # (published by the RootCACertPublisher into every namespace) signs the
    # API server's serving certificate and is the right fallback.
    hub_ca_data=$(oc_hub get configmap kube-root-ca.crt -n default \
      -o jsonpath='{.data.ca\.crt}' 2>/dev/null | base64 -w0 || true)
  fi
  [ -n "${hub_ca_data}" ] || die "Could not obtain the hub API server CA for the Kiali kubeconfig"

  mkdir -p "${TMP_DIR}"
  cat > "${TMP_DIR}/kiali-hub-kubeconfig" <<KUBECONFIG
apiVersion: v1
kind: Config
clusters:
- name: local-cluster
  cluster:
    server: ${hub_server}
    certificate-authority-data: ${hub_ca_data}
contexts:
- name: default
  context:
    cluster: local-cluster
    user: kiali
    namespace: ${SECURE_CP_NAMESPACE}
current-context: default
preferences: {}
users:
- name: kiali
  user:
    token: ${token}
KUBECONFIG

  # The secret lives in secure-mcm-ns — the policy's own namespace — because
  # the protected hub restricts hub-template lookups to that namespace; the
  # policy references it via .PolicyMetadata.namespace for the same reason.
  # It is only the lookup source for the secret policy below.
  oc_hub create secret generic "${KIALI_HUB_KUBECONFIG_SECRET}" \
    -n secure-mcm-ns \
    --from-file=kubeconfig="${TMP_DIR}/kiali-hub-kubeconfig" \
    --dry-run=client -o yaml | oc_hub apply -f -

  # The policy below hub-template-lookups that secret and re-renders whenever
  # it changes, so a re-minted token re-propagates on the next evaluation
  # without any manual rollout.
  info "=== Creating Kiali multi-cluster secret policy (spoke) ==="
  oc_hub apply -n secure-mcm-ns -f - <<EOF
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-kiali-secret
spec:
  remediationAction: enforce
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: kiali-multi-cluster-secret
        spec:
          remediationAction: enforce
          severity: medium
          pruneObjectBehavior: DeleteIfCreated
          object-templates:
            - complianceType: musthave
              objectDefinition:
                apiVersion: v1
                kind: Secret
                metadata:
                  name: kiali-multi-cluster-secret
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "secure-mcm").status.controlPlaneNamespace hub}}'
                  labels:
                    # Triggers the operator watch that rolls the Kiali pod
                    # when this secret appears or changes.
                    kiali.io/kiali-multi-cluster-secret: "true"
                type: Opaque
                data:
                  # Key = the hub's mesh cluster name as Kiali displays and
                  # correlates it — NOT the kube-context name. ("v1" is the
                  # core API group; an empty apiVersion fails lookup. The
                  # lookup namespace is .PolicyMetadata.namespace because the
                  # protected hub restricts lookups to the policy namespace —
                  # that is why kiali-hub-kubeconfig lives there.)
                  local-cluster: '{{hub (lookup "v1" "Secret" .PolicyMetadata.namespace "${KIALI_HUB_KUBECONFIG_SECRET}").data.kubeconfig hub}}'
---
apiVersion: policy.open-cluster-management.io/v1
kind: PlacementBinding
metadata:
  name: binding-kiali-secret
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: kiali-home-placement
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-kiali-secret
EOF

  wait_for "Kiali secret policy compliant" 600 \
    "test \"\$(oc_hub get policy policy-kiali-secret -n secure-mcm-ns -o jsonpath='{.status.compliant}' 2>/dev/null)\" = Compliant"
  # The operator detects the labeled secret and rolls the Kiali pod with it
  # mounted; the rollout wait doubles as the "secret actually landed" check.
  wait_for "spoke Kiali rollout (multi-cluster secret mounted)" 600 \
    "oc_spoke rollout status deployment/${KIALI_INSTANCE_NAME} -n ${SECURE_CP_NAMESPACE} --timeout=10s"
  info "[ok] Kiali is in multi-cluster configuration"
}

CERT_MANAGER_TRUST_CHAIN='
---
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
'

install_infrastructure() {
  info "=== Creating ManagedClusterSet and MCM namespaces ==="
  oc_hub apply -f - <<'EOF'
apiVersion: cluster.open-cluster-management.io/v1beta2
kind: ManagedClusterSet
metadata:
  name: demo-cluster-set
EOF

  oc_hub label managedcluster local-cluster \
    cluster.open-cluster-management.io/clusterset=demo-cluster-set --overwrite \
    || die "Failed to label local-cluster"

  oc_hub label managedcluster "${SPOKE_NAME}" \
    cluster.open-cluster-management.io/clusterset=demo-cluster-set --overwrite \
    || die "Failed to label ${SPOKE_NAME}"

  oc_hub create namespace unsecure-mcm-ns --dry-run=client -o yaml | oc_hub apply -f -
  oc_hub create namespace secure-mcm-ns --dry-run=client -o yaml | oc_hub apply -f -
}

install_placements() {
  info "=== Creating ClusterSet bindings and Placements in both MCM namespaces ==="
  oc_hub apply -f - <<'EOF'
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

  local namespace placement elapsed selected decided expected
  expected=$(printf '%s\n' local-cluster "${SPOKE_NAME}" | sort -u | paste -sd, -)
  for namespace in secure-mcm-ns unsecure-mcm-ns; do
    placement="${namespace%-mcm-ns}-demo-placement"
    oc_hub wait managedclustersetbinding/demo-cluster-set -n "${namespace}" \
      --for=condition=Bound --timeout=120s || die "ClusterSet binding is not Bound in ${namespace}"
    elapsed=0
    while true; do
      selected=$(oc_hub get placement "${placement}" -n "${namespace}" \
        -o jsonpath='{.status.numberOfSelectedClusters}' 2>/dev/null || true)
      decided=$(oc_hub get placementdecision -n "${namespace}" \
        -l cluster.open-cluster-management.io/placement="${placement}" \
        -o jsonpath='{range .items[*].status.decisions[*]}{.clusterName}{"\n"}{end}' 2>/dev/null \
        | sed '/^$/d' | sort -u | paste -sd, -) || decided=''
      if [ "${selected}" = 2 ] && [ "${decided}" = "${expected}" ]; then
        info "[ok] ${namespace}/${placement} selected both demo clusters"
        break
      fi
      if [ "${elapsed}" -ge 120 ]; then
        oc_hub describe placement "${placement}" -n "${namespace}" || true
        oc_hub get placementdecision -n "${namespace}" -l cluster.open-cluster-management.io/placement="${placement}" -o yaml || true
        die "Placement in ${namespace} did not select both demo clusters"
      fi
      sleep 5
      elapsed=$((elapsed + 5))
    done
  done
}

install_trust_chain() {
  info "=== Deploying cert-manager trust chain in secure-mcm-ns ==="
  echo "${CERT_MANAGER_TRUST_CHAIN}" | oc_hub apply -n secure-mcm-ns -f - \
    || die "Failed to create cert-manager trust chain"

  oc_hub wait certificate mesh-root-ca -n secure-mcm-ns --for=condition=Ready --timeout=60s \
    || die "Root CA certificate did not become ready"
}

# The mesh operator is a prerequisite; the controller does not install it.
# Install the OSSM operator via an OLM subscription on both clusters.
# The addon distributes Istio remote discovery secrets through ManifestWorkReplicaSet,
# which requires the ManifestWorkReplicaSet feature gate on the hub's ClusterManager.
# Without it the ManifestWorkReplicaSet objects are created but never processed —
# remote secrets are silently not distributed.
enable_mwrs_feature_gate() {
  if oc_hub get clustermanager cluster-manager \
      -o jsonpath='{.spec.workConfiguration.featureGates[?(@.feature=="ManifestWorkReplicaSet")].mode}' 2>/dev/null \
      | grep -q Enable; then
    info "[ok] ManifestWorkReplicaSet feature gate already enabled"
    return 0
  fi

  info "=== Enabling ManifestWorkReplicaSet feature gate on ClusterManager ==="
  oc_hub patch clustermanager cluster-manager --type=merge \
    -p '{"spec":{"workConfiguration":{"featureGates":[{"feature":"ManifestWorkReplicaSet","mode":"Enable"}]}}}' \
    || die "Failed to enable ManifestWorkReplicaSet feature gate"

  # The gate deploys the hub work controller that processes ManifestWorkReplicaSets.
  wait_for "cluster-manager-work-controller available" 300 \
    "oc_hub rollout status deployment/cluster-manager-work-controller -n open-cluster-management-hub --timeout=10s"
  info "[ok] cluster-manager-work-controller is available"
}

install_mesh_operator() {
  local oc_fn label
  for oc_fn in oc_hub oc_spoke; do
    label=$([ "${oc_fn}" = "oc_hub" ] && echo hub || echo spoke)
    info "=== Installing OSSM operator subscription on ${label} ==="
    "${oc_fn}" apply -f - <<'EOF'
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
}

install_mcm_crs() {
  info "=== Creating MultiClusterMesh CRs ==="
  oc_hub apply -f - <<'EOF'
apiVersion: mesh.open-cluster-management.io/v1alpha1
kind: MultiClusterMesh
metadata:
  name: unsecure-mcm
  namespace: unsecure-mcm-ns
spec:
  placementRef:
    name: unsecure-demo-placement
EOF

  oc_hub apply -f - <<'EOF'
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
}

wait_for_mesh_ready() {
  local name=$1
  local namespace=$2
  local timeout=$3

  info "Waiting for ${namespace}/${name} to be ready (timeout: ${timeout}s)..."
  # TrustDistributed only exists when trust is configured; show the Ready reason
  # instead for meshes like unsecure-mcm that have no trust.
  local trust_configured
  trust_configured=$(oc_hub get multiclustermesh "${name}" -n "${namespace}" \
    -o jsonpath='{.spec.security.trust.certManager.issuerRef.name}' 2>/dev/null || true)
  local elapsed=0
  while true; do
    local ready
    ready=$(oc_hub get multiclustermesh "${name}" -n "${namespace}" \
      -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null || true)
    if [ "${ready}" = "True" ]; then
      info "[ok] ${name} is ready"
      return 0
    fi

    local detail
    if [ -n "${trust_configured}" ]; then
      local trust
      trust=$(oc_hub get multiclustermesh "${name}" -n "${namespace}" \
        -o jsonpath='{.status.clusterStatus[0].conditions[?(@.type=="TrustDistributed")].reason}' 2>/dev/null || true)
      detail="Trust=${trust:-pending}"
    else
      local ready_reason
      ready_reason=$(oc_hub get multiclustermesh "${name}" -n "${namespace}" \
        -o jsonpath='{.status.conditions[?(@.type=="Ready")].reason}' 2>/dev/null || true)
      detail="Ready=${ready_reason:-pending}"
    fi
    echo "  ... ${detail} (${elapsed}s)"

    if [ "${elapsed}" -ge "${timeout}" ]; then
      warn "Timed out waiting for ${name} (may still be reconciling)"
      return 1
    fi
    sleep 15
    elapsed=$((elapsed + 15))
  done
}

wait_for_reconciliation() {
  info "=== Waiting for controller reconciliation ==="

  # The mesh operator is installed by this script (see install_mesh_operator);
  # wait for its CSV to reach Succeeded on both clusters before the meshes
  # can fully reconcile.
  local oc_fn csv_name
  for oc_fn in oc_hub oc_spoke; do
    local elapsed=0
    until ${oc_fn} get csv -n openshift-operators 2>/dev/null | grep -q servicemeshoperator3; do
      if [ "${elapsed}" -ge 300 ]; then
        die "Timed out waiting for OSSM operator CSV on $(${oc_fn} config current-context 2>/dev/null || echo cluster)"
      fi
      info "Waiting for OSSM operator CSV..."
      sleep 10
      elapsed=$((elapsed + 10))
    done
    csv_name=$(${oc_fn} get csv -n openshift-operators -o name 2>/dev/null | grep servicemeshoperator3 | head -1 || true)
    ${oc_fn} wait "${csv_name}" -n openshift-operators \
      --for=jsonpath='{.status.phase}'=Succeeded --timeout=300s
  done

  wait_for_mesh_ready "unsecure-mcm" "unsecure-mcm-ns" "${RECONCILE_TIMEOUT}"
  wait_for_mesh_ready "secure-mcm" "secure-mcm-ns" "${RECONCILE_TIMEOUT}"
}

# IstioCNI is a cluster-level prerequisite, not a per-mesh resource: apply one
# policy bound to a Placement that covers every cluster needing CNI. Both demo
# Placements select the same two clusters, so either works as the vehicle.
install_istiocni_policy() {
  info "=== Creating IstioCNI policy on the hub ==="
  oc_hub apply -n unsecure-mcm-ns -f - <<'EOF'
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

  wait_for "IstioCNI policy compliant" 600 \
    "test \"\$(oc_hub get policy policy-istiocni -n unsecure-mcm-ns -o jsonpath='{.status.compliant}' 2>/dev/null)\" = Compliant"
}

# Installs one mesh's Istio control plane and east-west gateway on every cluster
# the mesh's Placement selects, using ACM policies with hub templates — the
# recommended way to install Istio for a MultiClusterMesh (no direct spoke
# access needed). The hub templates resolve per cluster at propagation time:
# the control plane namespace is looked up from the mesh status, the cluster
# name is the ManagedCluster name, and the network falls back to the cluster
# name when the topology.istio.io/network label is absent. The mesh name is
# both the meshID and the CA trust domain, matching the addon's trust chain.
install_mesh_istio_policy() {
  local mesh=$1
  local ns=$2
  local placement=$3
  local istio_name=$4

  # Sail defaults istiod to 2Gi requests and creates an HPA that scales the
  # deployment past replicaCount; on resource-limited clusters (a hub already
  # running ACM plus observability) both keep the control planes and anything
  # else from scheduling. --reduce-resources gives the MCM istiods the same
  # modest footprint the discovered demo control planes already use.
  local pilot_values=""
  if [ "${REDUCE_RESOURCES}" = true ]; then
    pilot_values=$(cat <<'EOF'
                    pilot:
                      replicaCount: 1
                      autoscaleEnabled: false
                      resources:
                        requests:
                          cpu: 100m
                          memory: 512Mi
EOF
)
  fi

  info "=== Creating Istio control plane policy for ${mesh} ==="
  oc_hub apply -n "${ns}" -f - <<EOF
apiVersion: policy.open-cluster-management.io/v1
kind: Policy
metadata:
  name: policy-istio-${mesh}
spec:
  remediationAction: enforce
  disabled: false
  policy-templates:
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: istio-cp-${mesh}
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
                  name: ${istio_name}
                spec:
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "${mesh}").status.controlPlaneNamespace hub}}'
                  values:
                    meshConfig:
                      trustDomain: '${mesh}'
                      # Scope this istiod to its own namespaces. The demo runs
                      # several independent meshes (distinct CAs) per cluster,
                      # and unscoped istiods fight over every namespace's
                      # istio-ca-root-cert ConfigMap — a pod whose sidecar
                      # mounts a foreign root stays stuck in Init with
                      # "x509: certificate signed by unknown authority".
                      # The CP namespace and test-app namespace have the same
                      # names on every selected cluster, so one list serves
                      # them all. Remote-cluster discovery through the
                      # istio-remote-secret reads these same namespaces.
                      discoverySelectors:
                      - matchExpressions:
                        - key: kubernetes.io/metadata.name
                          operator: In
                          values:
                          - '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "${mesh}").status.controlPlaneNamespace hub}}'
                          - ${mesh}-testapp
                    global:
                      meshID: '${mesh}'
                      multiCluster:
                        clusterName: '{{hub .ManagedClusterName hub}}'
                      network: '{{hub (index .ManagedClusterLabels "topology.istio.io/network") | default .ManagedClusterName hub}}'
${pilot_values}
    - objectDefinition:
        apiVersion: policy.open-cluster-management.io/v1
        kind: ConfigurationPolicy
        metadata:
          name: istio-gw-${mesh}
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
                  namespace: '{{hub (lookup "mesh.open-cluster-management.io/v1alpha1" "MultiClusterMesh" .PolicyMetadata.namespace "${mesh}").status.controlPlaneNamespace hub}}'
                  labels:
                    # Gateway ownership: the demo runs one revision-scoped istiod
                    # per mesh on the same cluster (the Sail operator derives each
                    # revision from the Istio CR name), and a Gateway API gateway is
                    # only programmed by the istiod whose revision matches this
                    # label. Without it, no istiod claims the gateway and it stays
                    # Programmed=False with no service deployed.
                    istio.io/rev: '${istio_name}'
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
  name: binding-istio-${mesh}
placementRef:
  apiGroup: cluster.open-cluster-management.io
  kind: Placement
  name: ${placement}
subjects:
  - apiGroup: policy.open-cluster-management.io
    kind: Policy
    name: policy-istio-${mesh}
EOF

  wait_for "${mesh} Istio policy compliant" 600 \
    "test \"\$(oc_hub get policy policy-istio-${mesh} -n ${ns} -o jsonpath='{.status.compliant}' 2>/dev/null)\" = Compliant"
}

# The policies' hub templates read the meshes' status.controlPlaneNamespace,
# so it must be populated before they are applied.
wait_for_control_plane_namespaces() {
  wait_for "unsecure-mcm control plane namespace reported" 120 \
    "[ -n \"\$(read_control_plane_namespace unsecure-mcm unsecure-mcm-ns)\" ]"
  wait_for "secure-mcm control plane namespace reported" 120 \
    "[ -n \"\$(read_control_plane_namespace secure-mcm secure-mcm-ns)\" ]"
  info "unsecure-mcm control plane namespace: $(read_control_plane_namespace unsecure-mcm unsecure-mcm-ns)"
  info "secure-mcm control plane namespace:   $(read_control_plane_namespace secure-mcm secure-mcm-ns)"
}

install_discovered_istio_crs() {
  info "=== Creating standalone discovered Istio CRs ==="

  oc_hub create namespace discovered-hub-ns --dry-run=client -o yaml | oc_hub apply -f -
  oc_hub apply -f - <<'EOF'
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: discovered-hub-istio
spec:
  namespace: discovered-hub-ns
  values:
    meshConfig:
      # Keep this istiod out of the other meshes' namespaces: unscoped istiods
      # fight over every namespace's istio-ca-root-cert ConfigMap (see the
      # discoverySelectors note in install_mesh_istio_policy).
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - discovered-hub-ns
    # The discovered demo control planes carry no workloads; a modest request
    # (instead of the Sail default 2Gi) lets the third istiod schedule on hubs
    # already running ACM observability plus two mesh control planes.
    pilot:
      # One replica is enough for a demo control plane, and the hub is already
      # running ACM observability plus two mesh control planes. The operator
      # creates an HPA for istiod by default, which scales the deployment past
      # replicaCount regardless of the value — disable it or the second replica
      # cannot schedule on a full hub.
      replicaCount: 1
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

  oc_spoke create namespace discovered-spoke-ns --dry-run=client -o yaml | oc_spoke apply -f -
  oc_spoke apply -f - <<EOF
apiVersion: sailoperator.io/v1
kind: Istio
metadata:
  name: discovered-spoke-istio
spec:
  namespace: discovered-spoke-ns
  values:
    meshConfig:
      # Keep this istiod out of the other meshes' namespaces: unscoped istiods
      # fight over every namespace's istio-ca-root-cert ConfigMap (see the
      # discoverySelectors note in install_mesh_istio_policy).
      discoverySelectors:
      - matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: In
          values:
          - discovered-spoke-ns
    pilot:
      # One replica is enough for a demo control plane, and the hub is already
      # running ACM observability plus two mesh control planes. The operator
      # creates an HPA for istiod by default, which scales the deployment past
      # replicaCount regardless of the value — disable it or the second replica
      # cannot schedule on a full hub.
      replicaCount: 1
      autoscaleEnabled: false
      resources:
        requests:
          cpu: 100m
          memory: 512Mi
    global:
      meshID: discovered-spoke-id
      multiCluster:
        clusterName: ${SPOKE_NAME}
      network: network2
EOF
}

install_istio_resources() {
  install_istiocni_policy
  wait_for_control_plane_namespaces
  install_mesh_istio_policy unsecure-mcm unsecure-mcm-ns unsecure-demo-placement unsecure-cp
  install_mesh_istio_policy secure-mcm secure-mcm-ns secure-demo-placement secure-cp
  install_discovered_istio_crs
}

wait_for_secure_cp_istio() {
  local cp_ns
  cp_ns=$(read_control_plane_namespace secure-mcm secure-mcm-ns)
  if [ -z "${cp_ns}" ]; then
    die "secure-mcm has not reported status.controlPlaneNamespace yet"
  fi

  # mesh-hello sidecars need a signing istiod; Istio CRs are created just before verify_install.
  for oc_fn in oc_hub oc_spoke; do
    wait_for "secure-cp Istio control plane healthy on $(${oc_fn} config current-context 2>/dev/null || echo cluster)" 600 \
      "test \"\$(${oc_fn} get istio secure-cp -n ${cp_ns} -o jsonpath='{.status.state}' 2>/dev/null)\" = Healthy && \
       test \"\$(${oc_fn} get istio secure-cp -n ${cp_ns} -o jsonpath='{.status.conditions[?(@.type==\"Ready\")].status}' 2>/dev/null)\" = True"
  done

  # Runtime readiness beyond policy compliance: the east-west gateway's service
  # must have a LoadBalancer address before cross-network traffic can flow.
  for oc_fn in oc_hub oc_spoke; do
    wait_for "secure-mcm east-west gateway address on $(${oc_fn} config current-context 2>/dev/null || echo cluster)" 300 \
      "[ -n \"\$(${oc_fn} get service eastwestgateway-istio -n ${cp_ns} -o jsonpath='{.status.loadBalancer.ingress}' 2>/dev/null)\" ]"
  done
}

install_mesh_hello() {
  if [ "${INSTALL_MESH_HELLO}" != true ]; then
    return 0
  fi

  wait_for_secure_cp_istio

  info "=== Deploying mesh-hello test application on hub (${HUB_CTX}) ==="
  "${SCRIPT_DIR}/deploy-mesh-hello.sh" \
    -c "${HUB_CTX}" -m secure-mcm -n secure-mcm-ns install

  info "=== Deploying mesh-hello test application on spoke (${SPOKE_CTX}) ==="
  "${SCRIPT_DIR}/deploy-mesh-hello.sh" \
    -c "${SPOKE_CTX}" --mcm-context "${HUB_CTX}" \
    -m secure-mcm -n secure-mcm-ns install
}

install_mesh_observability() {
  if [ "${INSTALL_MESH_HELLO}" != true ] || [ "${ENABLE_OBSERVABILITY}" != true ]; then
    return 0
  fi

  local obs_script="${SCRIPT_DIR}/enable-mesh-observability.sh"
  [ -f "${obs_script}" ] || error "enable-mesh-observability.sh not found: ${obs_script}"

  info "=== Enabling secure-mcm metrics on hub (${HUB_CTX}) ==="
  "${obs_script}" install \
    --hub-context "${HUB_CTX}" \
    --cluster-context "${HUB_CTX}" \
    --istio-namespace "${SECURE_CP_NAMESPACE}" \
    --metrics-backend hub \
    --app-namespaces secure-mcm-testapp \
    --managed-cluster-name local-cluster

  # The obs script defaults its Kiali CR name to "kiali" and dies on a
  # mismatch, so point it at the demo instance explicitly.
  local kiali_cr_args=()
  if [ "${INSTALL_KIALI}" = true ]; then
    kiali_cr_args=(--kiali-cr-namespace "${SECURE_CP_NAMESPACE}" --kiali-name "${KIALI_INSTANCE_NAME}")
  fi

  info "=== Enabling secure-mcm metrics on spoke (${SPOKE_CTX}) ==="
  "${obs_script}" install \
    --hub-context "${HUB_CTX}" \
    --cluster-context "${SPOKE_CTX}" \
    --istio-namespace "${SECURE_CP_NAMESPACE}" \
    "${kiali_cr_args[@]}" \
    --metrics-backend hub \
    --app-namespaces secure-mcm-testapp \
    --managed-cluster-name "${SPOKE_NAME}"
}

uninstall_mesh_observability() {
  local obs_script="${SCRIPT_DIR}/enable-mesh-observability.sh"
  [ -f "${obs_script}" ] || return 0

  # Only pass the Kiali CR args when the CR exists: the obs script dies in
  # validation when --kiali-cr-namespace points at nothing, and that would
  # skip the UWM monitor removal for a Kiali-less install.
  local kiali_cr_args=()
  if oc_spoke get kiali "${KIALI_INSTANCE_NAME}" -n "${SECURE_CP_NAMESPACE}" &>/dev/null; then
    kiali_cr_args=(--kiali-cr-namespace "${SECURE_CP_NAMESPACE}" --kiali-name "${KIALI_INSTANCE_NAME}")
  fi

  info "=== Removing secure-mcm observability from spoke (${SPOKE_CTX}) ==="
  "${obs_script}" uninstall \
    --hub-context "${HUB_CTX}" \
    --cluster-context "${SPOKE_CTX}" \
    --istio-namespace "${SECURE_CP_NAMESPACE}" \
    "${kiali_cr_args[@]}" \
    --metrics-backend hub \
    --app-namespaces secure-mcm-testapp \
    --managed-cluster-name "${SPOKE_NAME}" 2>/dev/null || true

  info "=== Removing secure-mcm observability from hub (${HUB_CTX}) ==="
  "${obs_script}" uninstall \
    --hub-context "${HUB_CTX}" \
    --cluster-context "${HUB_CTX}" \
    --istio-namespace "${SECURE_CP_NAMESPACE}" \
    --metrics-backend hub \
    --app-namespaces secure-mcm-testapp \
    --managed-cluster-name local-cluster 2>/dev/null || true
}

verify_install() {
  info "=== Verification ==="
  echo ""
  echo "MCMs:"
  oc_hub get multiclustermesh --all-namespaces
  echo "Placements:"
  oc_hub get placement -n secure-mcm-ns
  oc_hub get placement -n unsecure-mcm-ns
  echo ""
  echo "Istio installation policies:"
  oc_hub get policy,placementbinding -n unsecure-mcm-ns 2>/dev/null | grep -E 'istio|NAME' || true
  oc_hub get policy,placementbinding -n secure-mcm-ns 2>/dev/null | grep -E 'istio|NAME' || true
  echo ""
  echo "Istio CRs on hub:"
  oc_hub get istios --all-namespaces 2>/dev/null || true
  echo ""
  echo "Istio CRs on spoke:"
  oc_spoke get istios --all-namespaces 2>/dev/null || true
  echo ""
  echo "ManifestWorks on local-cluster:"
  oc_hub get manifestwork -n local-cluster 2>/dev/null | grep multicluster-mesh || true
  echo ""
  echo "ManifestWorks on ${SPOKE_NAME}:"
  oc_hub get manifestwork -n "${SPOKE_NAME}" 2>/dev/null | grep multicluster-mesh || true
  echo ""
  echo "ManifestWorkReplicaSets (remote secret distribution):"
  oc_hub get manifestworkreplicaset -A 2>/dev/null || true
  echo ""
  echo "OSSM operator on hub:"
  oc_hub get csv -n openshift-operators 2>/dev/null | grep servicemesh || true
  echo ""
  echo "OSSM operator on spoke:"
  oc_spoke get csv -n openshift-operators 2>/dev/null | grep servicemesh || true
  echo ""
  echo "Kiali policies (secure-mcm-ns):"
  oc_hub get policy -n secure-mcm-ns 2>/dev/null | grep -E 'kiali|NAME' || true
  echo ""
  echo "Kiali CR on hub (headless):"
  oc_hub get kiali -A 2>/dev/null || true
  echo ""
  echo "Kiali CR on spoke (server):"
  oc_spoke get kiali -A 2>/dev/null || true
  echo ""
  echo "secure-mcm clusterStatus:"
  oc_hub get multiclustermesh secure-mcm -n secure-mcm-ns \
    -o jsonpath='{.status.clusterStatus}' 2>/dev/null | jq . || true
  echo ""
  info "Done."
  info "ACM Search may take 1-2 minutes to index Istio CRs."
}

# Prints the URLs a user needs after a run: the OpenShift consoles, and on
# install also the Kiali UI (spoke, secure mesh) and the mesh-hello demo app
# (when deployed).
print_demo_urls() {
  local hub_console spoke_console
  hub_console=$(oc_hub whoami --show-console 2>/dev/null || true)
  spoke_console=$(oc_spoke whoami --show-console 2>/dev/null || true)

  echo ""
  info "OpenShift Console URLs:"
  info "  Hub (${HUB_CTX}):     ${hub_console:-unavailable}"
  info "  Spoke (${SPOKE_CTX}): ${spoke_console:-unavailable}"

  # Everything below is deleted by uninstall, so it is only printed on install.
  [ "${COMMAND}" = install ] || return 0

  local cluster ctx hello_url
  if [ "${INSTALL_KIALI}" = true ]; then
    local kiali_url
    kiali_url=$(oc_spoke get route "${KIALI_INSTANCE_NAME}" -n "${SECURE_CP_NAMESPACE}" \
      -o jsonpath='https://{.spec.host}' 2>/dev/null || true)
    echo ""
    info "Kiali (secure mesh; home cluster = spoke, remote = local-cluster hub):"
    info "  spoke (${SPOKE_CTX}): ${kiali_url:-unavailable}"
  fi

  if [ "${INSTALL_MESH_HELLO}" = true ]; then
    echo ""
    info "mesh-hello demo URLs (auto-refreshing test app):"
    for cluster in hub spoke; do
      ctx="${HUB_CTX}"; [ "${cluster}" = spoke ] && ctx="${SPOKE_CTX}"
      hello_url=$(oc_for_ctx "${ctx}" get route mesh-hello-secure-mcm -n secure-mcm-testapp \
        -o jsonpath='http://{.spec.host}' 2>/dev/null || true)
      info "  ${cluster} (${ctx}): ${hello_url:-unavailable}"
    done
  fi
}

preflight_install() {
  info "=== Preflight checks ==="
  verify_tools
  verify_context "${HUB_CTX}" hub
  verify_context "${SPOKE_CTX}" spoke
  verify_mesh_clean oc_hub hub
  verify_mesh_clean oc_spoke spoke

  if [ "${MANAGE_ACM_INSTALL}" = "false" ]; then
    verify_acm_running
  fi
  return 0
}

do_install() {
  preflight_install
  resolve_repos

  if [ "${MANAGE_ACM_INSTALL}" = "true" ]; then
    install_acm_hub
  else
    verify_acm_running
  fi

  ensure_image_registry
  import_spoke
  install_cert_manager
  install_backend_controller
  enable_mwrs_feature_gate
  install_infrastructure
  install_placements
  install_trust_chain
  install_mesh_operator
  install_mcm_crs
  wait_for_reconciliation
  resolve_secure_cp_namespace
  install_kiali_placements
  install_kiali_operator
  install_kiali_secure_mesh
  install_kiali_remote_hub
  install_kiali_cross_cluster_secret
  install_ossmc
  install_istio_resources
  verify_install
  install_mesh_hello
  install_mesh_observability
  print_demo_urls
}

# Defaults SECURE_CP_NAMESPACE to the secure-mcm control plane namespace when
# the user did not set it. Called after the meshes are ready (status populated)
# and before anything that uses the control plane namespace (observability).
resolve_secure_cp_namespace() {
  if [ -n "${SECURE_CP_NAMESPACE}" ]; then
    return 0
  fi

  SECURE_CP_NAMESPACE=$(read_control_plane_namespace secure-mcm secure-mcm-ns)
  if [ -z "${SECURE_CP_NAMESPACE}" ]; then
    # Uninstall path: the mesh CR may already be gone, so fall back to the
    # derivation the controller uses.
    SECURE_CP_NAMESPACE=$(derive_control_plane_namespace secure-mcm-ns secure-mcm)
  fi
  info "Secure-mcm control plane namespace resolved to: ${SECURE_CP_NAMESPACE}"
}

uninstall_mesh_hello() {
  info "=== Removing mesh-hello test application from hub and spoke ==="
  "${SCRIPT_DIR}/deploy-mesh-hello.sh" \
    -c "${HUB_CTX}" -m secure-mcm -n secure-mcm-ns uninstall 2>/dev/null || true
  "${SCRIPT_DIR}/deploy-mesh-hello.sh" \
    -c "${SPOKE_CTX}" --mcm-context "${HUB_CTX}" \
    -m secure-mcm -n secure-mcm-ns uninstall 2>/dev/null || true
}

uninstall_istio_resources() {
  # The policies carry pruneObjectBehavior: DeleteIfCreated, so removing them
  # removes the Istio CRs, gateways, and IstioCNI they created.
  info "=== Removing Istio installation policies ==="
  oc_hub delete placementbinding binding-istiocni -n unsecure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete policy policy-istiocni -n unsecure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete placementbinding binding-istio-unsecure-mcm -n unsecure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete policy policy-istio-unsecure-mcm -n unsecure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete placementbinding binding-istio-secure-mcm -n secure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete policy policy-istio-secure-mcm -n secure-mcm-ns --ignore-not-found 2>/dev/null || true

  # Belt and suspenders: prune runs asynchronously and may not complete if the
  # policy framework is already torn down, so explicitly delete everything the
  # policies created (and the standalone discovered CRs, which no policy owns).
  info "=== Removing Istio CRs and gateways ==="
  oc_hub delete gateway eastwestgateway -n "$(read_control_plane_namespace unsecure-mcm unsecure-mcm-ns 2>/dev/null || derive_control_plane_namespace unsecure-mcm-ns unsecure-mcm)" --ignore-not-found 2>/dev/null || true
  oc_hub delete gateway eastwestgateway -n "$(read_control_plane_namespace secure-mcm secure-mcm-ns 2>/dev/null || derive_control_plane_namespace secure-mcm-ns secure-mcm)" --ignore-not-found 2>/dev/null || true
  oc_spoke delete gateway eastwestgateway -n "$(read_control_plane_namespace unsecure-mcm unsecure-mcm-ns 2>/dev/null || derive_control_plane_namespace unsecure-mcm-ns unsecure-mcm)" --ignore-not-found 2>/dev/null || true
  oc_spoke delete gateway eastwestgateway -n "$(read_control_plane_namespace secure-mcm secure-mcm-ns 2>/dev/null || derive_control_plane_namespace secure-mcm-ns secure-mcm)" --ignore-not-found 2>/dev/null || true
  oc_hub delete istio discovered-hub-istio --ignore-not-found 2>/dev/null || true
  oc_spoke delete istio discovered-spoke-istio --ignore-not-found 2>/dev/null || true
  oc_hub delete istio unsecure-cp secure-cp --ignore-not-found 2>/dev/null || true
  oc_spoke delete istio unsecure-cp secure-cp --ignore-not-found 2>/dev/null || true

  info "=== Removing IstioCNI ==="
  oc_hub delete istiocni default --ignore-not-found 2>/dev/null || true
  oc_spoke delete istiocni default --ignore-not-found 2>/dev/null || true
  oc_hub delete namespace istio-cni --ignore-not-found 2>/dev/null || true
  oc_spoke delete namespace istio-cni --ignore-not-found 2>/dev/null || true
}

uninstall_mcms() {
  info "=== Removing MCM CRs ==="
  oc_hub delete multiclustermesh unsecure-mcm -n unsecure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete multiclustermesh secure-mcm -n secure-mcm-ns --ignore-not-found 2>/dev/null || true

  info "Waiting for ManifestWork cleanup..."
  local elapsed=0
  while true; do
    local hub_count spoke_count
    hub_count=$(oc_hub get manifestwork -n local-cluster -o name 2>/dev/null | grep multicluster-mesh | wc -l | tr -d ' ') || hub_count=0
    spoke_count=$(oc_hub get manifestwork -n "${SPOKE_NAME}" -o name 2>/dev/null | grep multicluster-mesh | wc -l | tr -d ' ') || spoke_count=0
    if [ "${hub_count}" -eq 0 ] && [ "${spoke_count}" -eq 0 ]; then
      break
    fi
    if [ "${elapsed}" -ge 120 ]; then
      warn "ManifestWorks still present after 120s, continuing cleanup"
      break
    fi
    sleep 5
    elapsed=$((elapsed + 5))
  done
}

uninstall_cert_manager_stack() {
  info "=== Removing cert-manager trust chain ==="
  echo "${CERT_MANAGER_TRUST_CHAIN}" | oc_hub delete -n secure-mcm-ns -f - --ignore-not-found 2>/dev/null || true
  oc_hub delete certificate cacerts-local-cluster cacerts-"${SPOKE_NAME}" mesh-root-ca \
    -n secure-mcm-ns --ignore-not-found 2>/dev/null || true
  oc_hub delete issuer mesh-root-ca -n secure-mcm-ns --ignore-not-found 2>/dev/null || true

  if oc_hub get namespace cert-manager &>/dev/null; then
    info "=== Removing cert-manager ==="
    oc_hub delete -f "${CERT_MANAGER_URL}" --ignore-not-found 2>/dev/null || true
    oc_hub delete namespace cert-manager --ignore-not-found 2>/dev/null || true
  fi
}

uninstall_infrastructure() {
  info "=== Removing demo Placements and ClusterSet bindings ==="
  local namespace placement
  for namespace in secure-mcm-ns unsecure-mcm-ns; do
    placement="${namespace%-mcm-ns}-demo-placement"
    oc_hub delete placement "${placement}" -n "${namespace}" --ignore-not-found 2>/dev/null || true
    oc_hub delete managedclustersetbinding demo-cluster-set -n "${namespace}" --ignore-not-found 2>/dev/null || true
  done

  info "=== Removing cluster labels and namespaces ==="
  oc_hub label managedcluster local-cluster \
    cluster.open-cluster-management.io/clusterset- 2>/dev/null || true
  oc_hub label managedcluster "${SPOKE_NAME}" \
    cluster.open-cluster-management.io/clusterset- 2>/dev/null || true
  oc_hub delete managedclusterset demo-cluster-set --ignore-not-found 2>/dev/null || true

  # The control plane namespaces are auto-derived by the controller, which
  # labels them with the mesh identity; delete by that label on both clusters.
  local oc_fn mesh_name
  for oc_fn in oc_hub oc_spoke; do
    for mesh_name in unsecure-mcm secure-mcm; do
      "${oc_fn}" delete namespace \
        -l "mesh.open-cluster-management.io/mesh-name=${mesh_name}" \
        --ignore-not-found 2>/dev/null || true
    done
  done

  oc_hub delete namespace unsecure-mcm-ns secure-mcm-ns discovered-hub-ns \
    --ignore-not-found 2>/dev/null || true
  oc_spoke delete namespace discovered-spoke-ns \
    --ignore-not-found 2>/dev/null || true
}

uninstall_sail_crds() {
  info "=== Removing OSSM operator CSVs and CRDs ==="

  delete_subscriptions_matching oc_hub hub 'servicemesh'
  delete_installplans_matching oc_hub hub 'servicemesh'
  delete_csvs_matching oc_hub hub 'servicemesh' 300
  delete_crds_matching oc_hub hub 'sailoperator\.io|\.istio\.io' 300

  delete_subscriptions_matching oc_spoke spoke 'servicemesh'
  delete_installplans_matching oc_spoke spoke 'servicemesh'
  delete_csvs_matching oc_spoke spoke 'servicemesh' 300
  delete_crds_matching oc_spoke spoke 'sailoperator\.io|\.istio\.io' 300
}

uninstall_ossmc_on_cluster() {
  local ctx=$1
  local cluster=$2

  resolve_repos
  [ -n "${KIALI_REPO}" ] && [ -f "${KIALI_REPO}/Makefile" ] || {
    warn "kiali repo not found; skipping OSSMC removal on ${cluster}"
    return 0
  }

  info "=== Removing OSSMC plugin on ${cluster} ==="
  oc config use-context "${ctx}"
  (
    cd "${KIALI_REPO}"
    make ossmconsole-purge
  ) 2>/dev/null || true

  # Purge removes the OSSMConsole CR, plugin deployment, and console
  # registration but leaves the namespace holding the pushed plugin
  # imagestreams.
  oc --context "${ctx}" delete namespace ossmconsole --ignore-not-found --timeout=120s 2>/dev/null || true

  # The "kiali" namespace (dev imagestreams from a separate Kiali dev install,
  # if you did one) is intentionally left in place.
}

uninstall_ossmc() {
  uninstall_ossmc_on_cluster "${HUB_CTX}" hub
  uninstall_ossmc_on_cluster "${SPOKE_CTX}" spoke
}

# Removes everything the four Kiali policies distributed, plus the operator
# itself. Must run AFTER uninstall_ossmc: deleting the kiali.io CRDs takes the
# OSSMConsole CRD with them, so the OSSMConsole CR has to be gone first.
# The "kiali" namespace (dev imagestreams from a separate Kiali dev install,
# if you did one) is intentionally left in place.
uninstall_kiali() {
  info "=== Removing Kiali policies and PlacementBindings ==="
  oc_hub delete placementbinding -n secure-mcm-ns \
    binding-kiali-operator binding-kiali-secure-mesh binding-kiali-remote-hub binding-kiali-secret \
    --ignore-not-found 2>/dev/null || true
  oc_hub delete policy -n secure-mcm-ns \
    policy-kiali-operator policy-kiali-secure-mesh policy-kiali-remote-hub policy-kiali-secret \
    --ignore-not-found 2>/dev/null || true

  info "=== Removing Kiali CRs, secrets, and operator directly (prune is async) ==="
  local cpns
  cpns=$(read_control_plane_namespace secure-mcm secure-mcm-ns 2>/dev/null \
    || derive_control_plane_namespace secure-mcm-ns secure-mcm)
  # Spoke: the Kiali server and its mounted multi-cluster secret.
  oc_spoke delete kiali "${KIALI_INSTANCE_NAME}" -n "${cpns}" --ignore-not-found 2>/dev/null || true
  oc_spoke delete secret kiali-multi-cluster-secret -n "${cpns}" --ignore-not-found 2>/dev/null || true
  # Hub: the headless CR and the token-bearing source secret (in
  # secure-mcm-ns, next to the policy that lookups it).
  oc_hub delete kiali "${KIALI_INSTANCE_NAME}" -n "${cpns}" --ignore-not-found 2>/dev/null || true
  oc_hub delete secret "${KIALI_HUB_KUBECONFIG_SECRET}" -n secure-mcm-ns --ignore-not-found 2>/dev/null || true

  local oc_fn
  for oc_fn in oc_hub oc_spoke; do
    # Fully-qualified: on ACM hubs the short name matches ACM's subscription
    # kind and silently deletes nothing.
    "${oc_fn}" delete subscriptions.operators.coreos.com kiali-ossm \
      -n openshift-operators --ignore-not-found 2>/dev/null || true
  done
  # Match on "kiali-operator" (the CSV/installplan names), not "kiali": the
  # kiali namespace is intentionally kept and OLM copies unrelated operators'
  # CSVs into it, so a bare "kiali" pattern matches their rows — deleting and
  # re-matching copied CSVs until the cleanup wait expires.
  delete_installplans_matching oc_hub hub 'kiali-operator'
  delete_installplans_matching oc_spoke spoke 'kiali-operator'
  delete_csvs_matching oc_hub hub 'kiali-operator' 300
  delete_csvs_matching oc_spoke spoke 'kiali-operator' 300
  # CRDs last (also removes the OSSMConsole CRD — hence the ordering).
  delete_crds_matching oc_hub hub 'kiali\.io' 300
  delete_crds_matching oc_spoke spoke 'kiali\.io' 300

  info "=== Removing Kiali Placements ==="
  oc_hub delete placement kiali-home-placement kiali-remote-placement \
    -n secure-mcm-ns --ignore-not-found 2>/dev/null || true
}

uninstall_backend() {
  info "=== Removing backend controller ==="
  helm uninstall "${BACKEND_IMAGE_NAME}" -n "${BACKEND_NAMESPACE}" \
    --kube-context="${HUB_CTX}" 2>/dev/null || true
  oc_hub delete namespace "${BACKEND_NAMESPACE}" --ignore-not-found 2>/dev/null || true
  delete_crds_matching oc_hub hub 'mesh\.open-cluster-management\.io' 120
}

deregister_spoke() {
  info "=== Removing spoke ${SPOKE_NAME} from ACM ==="
  oc_hub delete managedcluster "${SPOKE_NAME}" --ignore-not-found --timeout=300s 2>/dev/null || true
  oc_hub delete namespace "${SPOKE_NAME}" --ignore-not-found 2>/dev/null || true
}

uninstall_acm_spoke() {
  if [ "${MANAGE_ACM_INSTALL}" != "true" ]; then
    return 0
  fi

  info "=== Removing ACM klusterlet CSVs and CRDs from spoke ==="
  delete_subscriptions_matching oc_spoke spoke \
    'open-cluster-management|cluster-manager|multiclusterhub|klusterlet|advanced-cluster-management'
  delete_csvs_matching oc_spoke spoke \
    'open-cluster-management|cluster-manager|multiclusterhub|klusterlet|advanced-cluster-management' 300
  delete_crds_matching oc_spoke spoke '\.open-cluster-management\.io' 300
}

uninstall_acm_hub() {
  if [ "${MANAGE_ACM_INSTALL}" != "true" ]; then
    info "[ok] ACM left in place (--manage-acm-install false)"
    return 0
  fi

  info "=== Removing ACM from hub ==="
  oc_hub delete mch multiclusterhub -n open-cluster-management --ignore-not-found --timeout=600s 2>/dev/null || true
  # The MCH delete can hang forever: its finalize loop lists resources whose
  # CRDs the sweep below removes (ACM 5.0.1 lists
  # Subscription.apps.open-cluster-management.io), so a lingering finalizer
  # blocks deletion — and an immediate reinstall patches the still-deleting
  # object and never starts. Strip the finalizer if the object lingers.
  if oc_hub get mch multiclusterhub -n open-cluster-management &>/dev/null; then
    warn "MCH still present after delete; clearing its finalizers so it can finish deleting"
    oc_hub patch mch multiclusterhub -n open-cluster-management \
      --type=merge -p '{"metadata":{"finalizers":[]}}' 2>/dev/null || true
  fi
  oc_hub delete subscription acm-operator-subscription -n open-cluster-management --ignore-not-found 2>/dev/null || true

  local csv
  csv=$(oc_hub get csv -n open-cluster-management -o name 2>/dev/null | grep advanced-cluster-management | head -1 || true)
  if [ -n "${csv}" ]; then
    oc_hub delete "${csv}" -n open-cluster-management --ignore-not-found 2>/dev/null || true
  fi

  oc_hub delete operatorgroup open-cluster-management -n open-cluster-management --ignore-not-found 2>/dev/null || true
  oc_hub delete namespace open-cluster-management --ignore-not-found --timeout=600s 2>/dev/null || true

  delete_subscriptions_matching oc_hub hub \
    'advanced-cluster-management|open-cluster-management|cluster-manager|multiclusterhub|klusterlet'
  delete_csvs_matching oc_hub hub \
    'advanced-cluster-management|open-cluster-management|cluster-manager|multiclusterhub|klusterlet|submariner|volsync' 600
  delete_crds_matching oc_hub hub '\.open-cluster-management\.io' 600

  info "[ok] ACM removed from hub"
}

do_uninstall() {
  set +e
  info "=== Uninstalling multi-cluster demo resources ==="
  info "Hub context: ${HUB_CTX}"
  info "Spoke context: ${SPOKE_CTX}"
  info "manage-acm-install: ${MANAGE_ACM_INSTALL}"

  resolve_secure_cp_namespace
  uninstall_mesh_observability
  uninstall_mesh_hello

  uninstall_istio_resources
  uninstall_mcms
  uninstall_cert_manager_stack
  uninstall_infrastructure
  uninstall_sail_crds
  uninstall_ossmc
  uninstall_kiali
  uninstall_backend
  deregister_spoke
  uninstall_acm_spoke
  uninstall_acm_hub

  info "=== Verifying CSV and CRD cleanup ==="
  verify_operator_cleanup oc_hub hub 'servicemesh|kiali-operator' \
    'sailoperator\.io|\.istio\.io|mesh\.open-cluster-management\.io|kiali\.io'
  verify_operator_cleanup oc_spoke spoke \
    'servicemesh|kiali-operator|open-cluster-management|cluster-manager|multiclusterhub|klusterlet|advanced-cluster-management' \
    'sailoperator\.io|\.istio\.io|\.open-cluster-management\.io|kiali\.io'
  if [ "${MANAGE_ACM_INSTALL}" = "true" ]; then
    verify_operator_cleanup oc_hub hub \
      'advanced-cluster-management|open-cluster-management|cluster-manager|multiclusterhub|klusterlet|submariner|volsync' \
      '\.open-cluster-management\.io'
  fi

  info "Done. Demo resources removed."
  print_demo_urls
}

cleanup() {
  rm -rf "${TMP_DIR}"
}

trap cleanup EXIT

parse_args "$@"

info "Hub context:        ${HUB_CTX}"
info "Spoke context:      ${SPOKE_CTX}"
info "Spoke name:         ${SPOKE_NAME}"
info "install-kiali:      ${INSTALL_KIALI}"
info "install-ossmc:      ${INSTALL_OSSMC}"
info "manage-acm-install: ${MANAGE_ACM_INSTALL}"
info "install-mesh-hello: ${INSTALL_MESH_HELLO}"
info "enable-observability: ${ENABLE_OBSERVABILITY}"
info "reduce-resources:   ${REDUCE_RESOURCES}"

case "${COMMAND}" in
  install) do_install ;;
  uninstall) do_uninstall ;;
esac
