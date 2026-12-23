#!/bin/bash

################################################
# This script copies the Kiali frontend source
# to a local OSSMC plugin git repo.
################################################

# exit immediately on error
set -eu

# Where this script is located.
# It is assumed this directory is inside the same plugin dest repo where the files are to be copied.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"

# This is where we will clone the source repo - it must exist but be empty.
TMP_DIR="/tmp/KIALI_OSSM.tmp"
if [ -d "${TMP_DIR}" ]; then
  rm -rf ${TMP_DIR}/{*,.[!.]*}
fi
mkdir -p "${TMP_DIR}"
SOURCE_REPO="${TMP_DIR}/kiali-source"

# SOURCE_DIR = Relative directory inside the local Kiali repo whose content will be copied.
# SOURCE_LOCALES_DIR = Relative directory inside the local Kiali repo whose locales will be copied.
# SOURCE_TESTS_DIR = Relative directory inside the local Kiali repo whose cypress tests will be copied.
# SOURCE_E2E_SUBDIRS = Subdirectories of frontend/e2e (Playwright) that will be copied.
# DEST_DIR = Relative directory inside the local OSSM repo where the Kiali files will be copied.
# DEST_TESTS_DIR = Relative directory inside the local OSSM repo where the Kiali cypress tests will be copied.
# DEST_E2E_DIR = Relative directory inside the local OSSM repo where the Kiali Playwright e2e tree will be copied.
SOURCE_DIR="frontend/src"
SOURCE_LOCALES_DIR="frontend/public/locales"
SOURCE_TESTS_DIR="frontend/cypress/integration"
SOURCE_E2E_SUBDIRS="tests pages utils fixtures"
DEST_DIR="plugin/src/kiali"
DEST_TESTS_DIR="plugin/cypress/integration/kiali"
DEST_E2E_DIR="plugin/e2e"

# The URL of the remote git repo to clone
DEFAULT_SOURCE_REPO_URL="https://github.com/kiali/kiali.git"
SOURCE_REPO_URL="${DEFAULT_SOURCE_REPO_URL}"

# The git ref (branch or tag name) to checkout when cloning the source repo
DEFAULT_SOURCE_REF="master"
SOURCE_REF="${DEFAULT_SOURCE_REF}"
PULL_REQUEST=""
SKIP_BRANCH="false"

# This is to be the top-level directory of the local OSSM git repo.
# This is where DEST_DIR should be located.
DEFAULT_DEST_REPO="${SCRIPT_DIR}/.."
DEST_REPO=${DEFAULT_DEST_REPO}

while [[ $# -gt 0 ]]; do
  key="$1"
  case $key in
    -dr|--dest-repo)     DEST_REPO="$2"         ;shift;shift ;;
    -sb|--skip-branch)   SKIP_BRANCH="true"     ;shift ;;
    -pr|--pull-request)  PULL_REQUEST="$2"      ;shift;shift ;;
    -sr|--source-ref)    SOURCE_REF="$2"        ;shift;shift ;;
    -su|--source-url)    SOURCE_REPO_URL="$2"   ;shift;shift ;;
    -h|--help)
      cat <<HELPMSG
$0 [option...]

Valid options:
  -dr|--dest-repo <directory>
      The top level directory of the destination git repo where the Kiali
      code will be copied. This is where you cloned the OSSMC git repository.
      The Kiali "${SOURCE_DIR}" content will be copied to this destination
      repo's "${DEST_DIR}" directory.
      Default: ${DEFAULT_DEST_REPO}

  -sb|--skip-branch
      Skip creating a new branch and committing. The Kiali source files will be
      copied onto the currently checked out branch as unstaged changes.
      Useful when you already have an OSSMC branch and want to test it
      together with a Kiali PR.
      Default: A new branch is created and changes are committed.

  -pr|--pull-request <pull request number>
      A git reference (pull request number) found in the remote source repo. This is the
      Kiali pull request that will be checked out when cloning the remote source repo.
      This option takes precedence over the --source-ref option
      See also: --source-ref
      Default: ""

  -sr|--source-ref <branch or tag name>
      A git reference (branch or tag name) found in the remote source repo. This is the
      branch or tag that will be checked out when cloning the remote source repo.
      See also: --source-url
      Default: ${DEFAULT_SOURCE_REF}

  -su|--source-url <URL>
      The URL to the remote git repo where the Kiali code is located.
      This is what will be cloned. It contains the Kiali frontend source.
      This repo's content at "${SOURCE_DIR}" will be copied to the destination
      repo's "${DEST_DIR}" directory.
      See also: --source-ref
      Default: ${DEFAULT_SOURCE_REPO_URL}
HELPMSG
      exit 1
      ;;
    *)
      echo "Unknown argument [$key].  Aborting."
      exit 1
      ;;
  esac
done

# The absolute source and destination directories

ABS_SOURCE_DIR="${SOURCE_REPO}/${SOURCE_DIR}"
ABS_SOURCE_LOCALES_DIR="${SOURCE_REPO}/${SOURCE_LOCALES_DIR}"
ABS_SOURCE_TESTS_DIR="${SOURCE_REPO}/${SOURCE_TESTS_DIR}"
ABS_SOURCE_E2E_DIR="${SOURCE_REPO}/frontend/e2e"
ABS_DEST_DIR="${DEST_REPO}/${DEST_DIR}"
ABS_DEST_TESTS_DIR="${DEST_REPO}/${DEST_TESTS_DIR}"
ABS_DEST_E2E_DIR="${DEST_REPO}/${DEST_E2E_DIR}"

# Validate the dest directories exist

if [ ! -d "${DEST_REPO}" ]; then
  echo "You must specify a valid destination git repo location: ${DEST_REPO}"
  exit 1
fi

if [ ! -d "${ABS_DEST_DIR}" ]; then
  echo "The destination directory is missing. Make sure it refers to a valid OSSMC git repo location: ${ABS_DEST_DIR}"
  exit 1
fi

# Clone the source repo and checkout the desired branch

echo "Cloning source repo [${SOURCE_REPO_URL}] (branch/tag [${SOURCE_REF}]) into [${SOURCE_REPO}]."
git clone --single-branch --branch ${SOURCE_REF} ${SOURCE_REPO_URL} ${SOURCE_REPO} &> /dev/null

# Sanity check - make sure what we cloned is expected and found on the actual Kiali github repo

if [ ! -d "${ABS_SOURCE_DIR}" ]; then
  echo "The source directory is missing. Make sure you cloned the correct repo and branch: ${ABS_SOURCE_DIR}"
  exit 1
fi

cd ${ABS_SOURCE_DIR}

if [ -n "${PULL_REQUEST}" ]; then
  echo "Applying changes from PR ${PULL_REQUEST} (https://github.com/kiali/kiali/pull/${PULL_REQUEST})"
  git fetch origin pull/${PULL_REQUEST}/head:pr-${PULL_REQUEST}
  git checkout pr-${PULL_REQUEST}

  GIT_REF="PR ${PULL_REQUEST}"
else
  GIT_REF="${SOURCE_REF}"
fi

COMMIT_HASH="$(git rev-parse HEAD)"
GITHUB_COMMIT_URL="https://github.com/kiali/kiali/tree/${COMMIT_HASH}/${SOURCE_DIR}"

if ! curl --silent --show-error --fail "${GITHUB_COMMIT_URL}" > /dev/null; then
  echo "The cloned git source does not appear to exist on GitHub."
  echo "${GITHUB_COMMIT_URL}"
  echo "Make sure you checked out a valid branch that tracks the actual Kiali repo."
  exit 1
fi

# Determine branch name to use for the new commit and prepare the commit message.

DATETIME_NOW="$(date --utc +'%F-%H-%M-%S')"
DEST_BRANCH="kiali-frontend-update-${DATETIME_NOW}"
COMMIT_MESSAGE=$(cat <<EOM
Copy of Kiali frontend source code
Kiali frontend source originated from:
* git ref:    ${GIT_REF}
* git commit: ${COMMIT_HASH}
* GitHub URL: ${GITHUB_COMMIT_URL}
EOM
)

cat <<EOM
=======
Copying:
  ${ABS_SOURCE_DIR}
to
  ${ABS_DEST_DIR}
=======
${COMMIT_MESSAGE}
EOM

# 1. Create a new branch in the dev repo so it can be used as
#    a PR without affecting any existing branches that already
#    exist in the dest repo. (Note that this new branch is
#    based off of the current branch that is checked out. The
#    user must ensure the branch currently checked out in the
#    dest repo is the desired one.)
# 2. Copy the files so the dest dir is a duplicate of the source dir.
# 3. Commit the files to the local repo with a descriptive commit message.

cd ${ABS_DEST_DIR}

if [ "${SKIP_BRANCH}" == "false" ]; then
  git checkout -b ${DEST_BRANCH}
fi

rm -rf ${ABS_DEST_DIR}/{*,.[!.]*}
# OSSMC does not run vendored Kiali unit tests (see plugin/rstest.config.ts).
# Skip __tests__, test-utils, and __mocks__ (unit-test fixtures). Keep mocks/ (MSW
# handlers used by the mock-server and REACT_APP_MOCK_API).
rsync -a --exclude='__tests__' --exclude='__mocks__' --exclude='test-utils' "${ABS_SOURCE_DIR}/" "${ABS_DEST_DIR}/"
cp -R ${ABS_SOURCE_LOCALES_DIR} ${ABS_DEST_DIR}

rm -rf ${ABS_DEST_TESTS_DIR}/{*,.[!.]*}
cp -R ${ABS_SOURCE_TESTS_DIR}/* ${ABS_DEST_TESTS_DIR}
# OSSMC has its own hooks.ts file, so we remove the Kiali one
rm ${ABS_DEST_TESTS_DIR}/common/hooks.ts

# Vendored tests sit one directory level deeper than in the kiali repo
# (integration/kiali/common/ vs integration/common/), so relative imports
# that reach into cypress/support/ need an extra "../".
find ${ABS_DEST_TESTS_DIR} -name '*.ts' -exec \
  sed -i "s|../support/|../../support/|g" {} +

# Sync the Kiali Playwright e2e tree (frontend/e2e -> plugin/e2e). The
# OSSMC-specific files (global-setup/, ossmc/) are not touched. Syncing from
# a ref without frontend/e2e (e.g. older release branches) skips this section.
if [ -d "${ABS_SOURCE_E2E_DIR}" ]; then
  echo
  echo "Copying Kiali Playwright e2e tree:"
  echo "  ${ABS_SOURCE_E2E_DIR}/{${SOURCE_E2E_SUBDIRS// /,}} -> ${ABS_DEST_E2E_DIR}/"
  mkdir -p "${ABS_DEST_E2E_DIR}"
  for e2e_dir in ${SOURCE_E2E_SUBDIRS}; do
    rm -rf "${ABS_DEST_E2E_DIR:?}/${e2e_dir}"
    cp -R "${ABS_SOURCE_E2E_DIR}/${e2e_dir}" "${ABS_DEST_E2E_DIR}/"
  done

  # The plugin package is CommonJS. Kiali's ESM dirname helper
  # (import.meta.url) is a syntax error once Playwright transpiles the
  # imported files to CJS; __dirname is available natively instead.
  find ${ABS_DEST_E2E_DIR}/tests ${ABS_DEST_E2E_DIR}/pages ${ABS_DEST_E2E_DIR}/utils ${ABS_DEST_E2E_DIR}/fixtures -name '*.ts' -exec \
    sed -i -e "/^import { fileURLToPath } from 'url';$/d" \
           -e "s|^const __dirname = path\.dirname(fileURLToPath(import\.meta\.url));$|// __dirname is a CommonJS global; kiali's ESM dirname helper does not apply here.|" {} +

  # OSSMC keeps the kiali istio hack scripts under _output/kiali
  # (see hack/download-hack-scripts.sh), not at the repo root.
  sed -i "s|path\.join(REPO_ROOT, 'hack/istio')|path.join(REPO_ROOT, '_output/kiali/hack/istio')|" \
    ${ABS_DEST_E2E_DIR}/utils/demoApps.ts

  # Direct page.goto calls and shared navigation must use the same Console routes.
  # Keep the adapter outside the vendored tree so future syncs preserve it.
  cat > "${ABS_DEST_E2E_DIR}/utils/kialiUrl.ts" <<'E2E_URL_EOF'
// Preserved by hack/copy-frontend-src-to-ossmc.sh when refreshing the upstream tests.
export { kialiUrl } from '../ossmc/utils/kialiUrl';
E2E_URL_EOF
else
  echo
  echo "NOTE: ${ABS_SOURCE_E2E_DIR} not found - skipping the Playwright e2e sync."
  echo "      The kiali Playwright tests live on master and the release branches"
  echo "      that carry the migration; older refs do not have frontend/e2e."
fi

cat > ${ABS_DEST_DIR}/README.md <<EOM
**WARNING**: The code in this directory comes from the kiali/kiali repository and should never be modified here.

Upstream Kiali unit tests (\`__tests__/\` under \`frontend/src\`), unit-test helpers (\`test-utils/\`), and unit-test fixtures (\`__mocks__/\`) are not copied here. OSSMC runs its own Rstest suite and vendored Cypress tests under \`plugin/cypress/integration/kiali/\`.

${COMMIT_MESSAGE}
EOM

if [ "${SKIP_BRANCH}" == "true" ]; then
  echo
  echo "=========="
  echo "Kiali frontend code has been copied to the current branch in the OSSMC git repo."
  echo "Changes are left unstaged. Review them with: git status"
else
  git add ${ABS_DEST_DIR}
  git add ${ABS_DEST_TESTS_DIR}
  git add ${ABS_DEST_E2E_DIR}

  if git diff-index --quiet HEAD --; then
    echo "There are no changes that need to be committed."
  else
    echo "Committing changes now."
    git commit --quiet --signoff -m "${COMMIT_MESSAGE}"

    GIT_REMOTE="$(cd ${ABS_DEST_DIR} && for r in $(git remote 2>/dev/null); do if [ "$r" != "origin" ]; then echo ${r}; break; fi; done)"
    echo
    echo "=========="
    echo "Kiali frontend code has been copied to a new branch in the OSSMC git repo."
    echo "Create a PR based on that branch:"
    echo "cd ${ABS_DEST_DIR} && git push ${GIT_REMOTE:-<the git remote name>} ${DEST_BRANCH}"
  fi
fi