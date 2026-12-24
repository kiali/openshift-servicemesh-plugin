# AI Agent Development Guide for OSSMC

This guide provides coding standards, development workflows, and common commands for AI agents and developers contributing to the OpenShift Service Mesh Console Plugin (OSSMC).

## Table of Contents

- [Supported Branches](#supported-branches)
- [Quick Reference](#quick-reference)
- [Repository Structure](#repository-structure)
- [Code Quality Standards](#code-quality-standards)
- [Building and Testing](#building-and-testing)
- [Development Workflows](#development-workflows)
- [File Protection Rules](#file-protection-rules)
- [Common Patterns and Best Practices](#common-patterns-and-best-practices)
- [Writing New E2E Tests](#writing-new-e2e-tests)
- [Troubleshooting](#troubleshooting)
- [Quick Command Reference](#quick-command-reference)
- [Creating Pull Requests](#creating-pull-requests)
- [Important Reminders](#important-reminders)
- [Skills](#skills)
- [Additional Resources](#additional-resources)

---

## Supported Branches

The currently supported OSSMC release branches (which receive backports and security fixes) are:

| OSSM  | Branch | OSSMC Version |
|-------|--------|---------------|
| 3.4   | v2.27  | 2.27          |
| 3.3   | v2.22  | 2.22          |
| 3.2   | v2.17  | 2.17          |
| 3.1   | v2.11  | 2.11          |
| 3.0   | v2.4   | 2.4           |

In addition, `main` is the active development branch for the next release.

---

## Quick Reference

### Essential Commands

```bash
# Prepare dev environment (oc login required only when using KIALI_URL=route)
make prepare-dev-env -e KIALI_URL=route

# Run locally (two terminals) - make start / make start-console wrap the yarn commands below
cd plugin && yarn start           # Plugin dev server on http://localhost:9001
cd plugin && yarn start-console   # Console on http://localhost:9000 (requires oc login)

# Run with mock server (three terminals; no Kiali backend in cluster needed, but oc login is still required for the console bridge)
cd plugin && yarn mock-server     # Mock API on http://localhost:3001
cd plugin && yarn start           # Plugin dev server
cd plugin && KIALI_URL=http://localhost:3001 yarn start-console   # Console

# Build plugin
cd plugin && yarn install && yarn build

# Build container image
make build-plugin-image

# Deploy to cluster (uses quay.io latest image)
oc login
make deploy-plugin enable-plugin

# Lint and format
cd plugin && yarn lint            # ESLint (excludes kiali server synced code)
cd plugin && yarn prettier        # Prettier

# Type check and unit test (or: make typecheck / make test)
cd plugin && yarn tsc --noEmit
cd plugin && yarn test

# Run Playwright E2E tests (all NEW tests go here — the Cypress suite is frozen)
cd plugin && yarn playwright:run  # Headless (core-1 and core-2)
cd plugin && yarn playwright:ui   # Interactive UI mode

# Run legacy Cypress E2E tests (debugging existing tests only — do not add new ones)
cd plugin && yarn cypress:run     # Headless (core-1 and core-2)
```

### Prerequisites

- **Node.js** >= 24 with **corepack** enabled (`corepack enable`)
- **Yarn** 4.12.0 (managed via corepack, pinned in `plugin/package.json`)
- **OpenShift** cluster with Service Mesh or Istio (for cluster-connected dev)
- **Kiali Server** deployed in the cluster
- `oc` CLI on PATH
- `podman` or `docker` on PATH (set `DORP=docker` if using Docker)

---

## Repository Structure

```
openshift-servicemesh-plugin/
├── AGENTS.md                    # This file
├── Makefile                     # Root Makefile (VERSION, includes make/*.mk)
├── README.md                    # User-facing dev guide
├── .github/workflows/           # CI, release, nightly, test image workflows
├── .claude/code-reviewer/       # Claude code-reviewer config + reference docs
├── .cursor/code-reviewer/       # Cursor code-reviewer config + reference docs
├── deploy/docker/               # Dockerfiles (Cypress and Playwright test images)
├── hack/                        # Automation scripts
│   ├── copy-frontend-src-to-ossmc.sh   # Sync Kiali UI to plugin/src/kiali/ and e2e to plugin/e2e/
│   ├── download-hack-scripts.sh        # Download Kiali hack/istio scripts
│   ├── fleet-mesh/                     # Fleet Service Mesh demo cluster setup scripts
│   └── update-version-string.sh        # Bump version across files
├── make/                        # Included Makefiles
│   ├── Makefile.plugin.mk       # Plugin build, package, and quick-deploy targets
│   ├── Makefile.cluster.mk      # Cluster image push/deploy targets
│   ├── Makefile.container.mk    # Cypress and Playwright test image builds
│   └── Makefile.test.mk         # Local dev loop and test targets
└── plugin/                      # Main application
    ├── package.json             # Dependencies, scripts, engine constraints
    ├── tsconfig.json            # TypeScript config with path aliases
    ├── webpack.config.ts        # Webpack 5 config
    ├── cypress.config.ts        # Legacy Cypress E2E config (frozen suite)
    ├── playwright.config.ts     # Playwright E2E config
    ├── console-extensions.ts    # OpenShift Console extension points
    ├── plugin-metadata.ts       # Plugin version metadata
    ├── manifest.yaml            # K8s deployment manifest
    ├── eslint.config.mjs        # ESLint rules (excludes src/kiali and vendored e2e)
    ├── .prettierrc.json         # Prettier config
    ├── .editorconfig            # EditorConfig
    ├── src/
    │   ├── fleet-mesh/          # ★ Fleet Service Mesh perspective
    │   │   ├── components/      # OverviewPage, MeshDetailPage, ControlPlanesPage, ...
    │   │   ├── hooks/           # useFleetMeshItems, useEnrichedControlPlanes, ...
    │   │   ├── fleet-mesh-extensions.ts  # Console routes/nav for fleet perspective
    │   │   └── rstest.fleet-mesh.config.ts  # Fleet-mesh unit test config (merged into root rstest)
    │   ├── lite/                # ★ Istios/Kialis service mesh menus
    │   │   ├── components/      # Istios/Kialis pages
    │   │   └── lite-extensions.ts # Console routes/nav for Istios/Kialis menus
    │   ├── openshift/           # ★ OSSMC/Kiali integration code
    │   │   ├── components/      # KialiContainer, KialiController, ErrorPage
    │   │   ├── pages/           # GraphPage, OverviewPage, IstioConfigListPage, MeshPage
    │   │   ├── styles/          # GlobalStyle, variables.module.scss
    │   │   ├── utils/           # IstioResources, KialiIntegration, Reducer
    │   │   └── i18n.ts          # i18n initialization
    │   └── kiali/               # ⚠ Vendored from kiali/kiali (DO NOT EDIT)
    ├── e2e/                     # ★ Playwright E2E tests (all NEW tests go here)
    │   ├── ossmc/               # ★ OSSMC-owned specs, pages, utils (console auth, routes)
    │   ├── global-setup/        # ★ OSSMC-owned auth.setup.ts (Console OAuth login)
    │   ├── tests/               # ⚠ Vendored from kiali/kiali frontend/e2e (DO NOT EDIT)
    │   ├── pages/               # ⚠ Vendored from kiali/kiali frontend/e2e (DO NOT EDIT)
    │   ├── utils/               # ⚠ Vendored from kiali/kiali frontend/e2e (DO NOT EDIT)
    │   └── fixtures/            # ⚠ Vendored from kiali/kiali frontend/e2e (DO NOT EDIT)
    ├── cypress/                 # Legacy Cypress E2E tests (frozen — no new tests)
    │   └── integration/
    │       ├── openshift/       # OSSMC-specific legacy tests
    │       └── kiali/           # ⚠ Vendored from kiali/kiali (DO NOT EDIT)
    └── mock-server/             # Express mock API using MSW handlers
```

### Key Boundaries

In the repository tree above, `★` marks plugin-owned code you edit in this repo; `⚠` marks vendored upstream code.

- **`plugin/src/openshift/`** — OSSMC/Kiali integration code. Primary development target for the Service Mesh perspective.
- **`plugin/src/fleet-mesh/`** — Fleet Service Mesh perspective (multi-cluster meshes, control planes, ACM integration). Register routes in `fleet-mesh-extensions.ts` (imported by `console-extensions.ts`).
- **`plugin/src/lite/`** — Istios/Kialis list pages in service mesh perspective (visible even when no Kiali is integrated with OSSMC). Register routes in `lite-extensions.ts` (imported by `console-extensions.ts`).
- **`plugin/src/kiali/`** — Vendored copy of the Kiali UI. Synced via `hack/copy-frontend-src-to-ossmc.sh`. **Do not edit directly** — changes belong in the [kiali/kiali](https://github.com/kiali/kiali) repo.
- **`plugin/e2e/`** — Playwright E2E suite. `plugin/e2e/ossmc/` and `plugin/e2e/global-setup/` are OSSMC-owned; `tests/`, `pages/`, `utils/`, and `fixtures/` are vendored from kiali/kiali `frontend/e2e/` via the sync script. **Do not edit the vendored subdirectories directly** — changes belong in the kiali/kiali repo.
- **`plugin/cypress/integration/kiali/`** — Vendored Cypress tests from kiali/kiali. **Do not edit directly.**
- **`plugin/cypress/integration/openshift/`** — Legacy OSSMC-specific Cypress tests. Frozen — no new tests; new coverage goes to `plugin/e2e/ossmc/`.
- **`hack/fleet-mesh/`** — Scripts and docs for standing up a Fleet Service Mesh demo cluster (see `hack/fleet-mesh/DEV-INSTALL.md`).

---

## Code Quality Standards

### TypeScript

#### General Rules

1. **Strict mode** is enabled (`strict: true`), but `noImplicitAny` is `false`
2. **Explicit return types** required on functions (`@typescript-eslint/explicit-function-return-type`)
3. **No inferrable type annotations** — don't annotate types the compiler can infer
4. **Interface/type literal members sorted alphabetically** (`@typescript-eslint/member-ordering`)
5. **No `var`** — use `const`/`let` (`prefer-const: error`)
6. **Template literals** over string concatenation (`prefer-template: error`)
7. **Arrow functions** over function expressions in callbacks (`prefer-arrow-callback: error`)
8. **Comments explain "why", not "what"** — no comments that restate the code

#### Naming Conventions

- **PascalCase**: Components, types, interfaces, enums, classes (`KialiController`, `PluginConfig`)
- **camelCase**: Variables, functions, properties (`pluginConfig`, `handleGraphRoute`)
- **UPPER_SNAKE_CASE**: Stable constants and enum values (`ANONYMOUS_USER`, `API_PROXY`)
- **File names**: PascalCase for components and types (`KialiController.tsx`), camelCase for utilities

```typescript
enum DisplayMode {
  LARGE,
  SMALL
}
```

#### Event Handler Naming

- Handler methods on a component: `handle` + event name (`handleClick`, `handleChange`, `handleSubmit`)
- Callback props passed to a component: `on` + event name (`onSelect`, `onChange`, `onClose`)
- Use present tense, avoid clashing with native events

```typescript
type Props = {
  onChange: (val: string) => void;
};

const MyComponent: React.FC<Props> = ({ onChange }) => {
  const handleChange = (val: string): void => {
    onChange(val);
  };
  return <Item onClick={() => handleChange(item.name)} />;
};
```

#### Export Conventions

- **Page components** use default exports (required by OpenShift Console dynamic plugin SDK for lazy loading)
- **Shared components and utilities** use named exports

```typescript
// Page component — default export for console-extensions.ts
const GraphPage: React.FC = () => { ... };
export default GraphPage;

// Shared component — named export
export const KialiController: React.FC<Props> = ({ ... }) => { ... };
```

#### Import Ordering

Organize imports in three groups separated by blank lines:

```typescript
// 1. External packages
import * as React from 'react';
import { useLocation } from 'react-router-dom-v5-compat';
import { Page } from '@patternfly/react-core';

// 2. Path aliases (kiali internals)
import { store } from 'store/ConfigStore';
import { KialiAppState } from 'store/Store';

// 3. Relative imports (within src/openshift/)
import { refForKialiIstio } from './IstioResources';
```

- Use `import * as React from 'react'` (namespace import)
- Use path aliases from `tsconfig.json` for kiali internals, not deep relative paths
- Use relative imports within `src/openshift/`
- OpenShift Console SDK: `import { ... } from '@openshift-console/dynamic-plugin-sdk'`

#### Component Patterns

- **Page components**: Functional `React.FC`, hooks (`useLocation`, `useNavigate`), default export
- **Shared components**: Named export, can be class or functional
- **Redux**: Class components use `connect()` + `mapDispatchToProps`; functional components use `store.getState()` or hooks
- **Props**: Defined adjacent to the component, named `{ComponentName}Props` or `{ComponentName}ReduxProps`
- **Testing hooks**: Use `data-test` attributes on interactive elements for E2E test selectors (Playwright `testIdAttribute`)

#### Styling

- CSS-in-JS via `typestyle`: `kialiStyle()` for style objects, `cssRule()` for global overrides
- SCSS modules for CSS variables only (`variables.module.scss`)
- PatternFly v6 classes: `pf-v6-c-*`
- Style constants as named exports: `export const globalStyle = kialiStyle({...})`

### Formatting

Prettier and EditorConfig enforce formatting automatically via a pre-commit hook (`pretty-quick --staged`).

- **Print width**: 120 characters
- **Quotes**: Single quotes
- **Trailing commas**: None
- **Arrow parens**: Avoid when possible
- **Indentation**: 2 spaces
- **Final newline**: Required
- **Trailing whitespace**: Trimmed (except `.md` files)

### Linting

ESLint lints `src/openshift/`, `src/fleet-mesh/`, `src/lite/`, `cypress/`, and the OSSMC-owned `e2e/ossmc/` + `e2e/global-setup/` directories (the vendored `e2e/tests|pages|utils|fixtures` trees are ignored):

```bash
cd plugin && yarn lint
```

The `src/kiali/` directory is explicitly excluded from linting and pre-commit hooks.

---

## Building and Testing

### Build Commands

```bash
# Full plugin build
cd plugin && yarn install && yarn build

# Development build
cd plugin && yarn build:dev

# Container image build
make build-plugin-image                                    # Default tag: dev
make -e CONTAINER_VERSION=v1.0.0 build-plugin-image        # Custom tag
make -e CONTAINER_VERSION=v1.0.0 build-push-plugin-multi-arch  # Multi-arch + push
```

### Testing

#### Unit Tests

```bash
# Run the full suite
make test
# or: cd plugin && yarn test
```

Unit tests for plugin-owned code are co-located under `plugin/src/` as `*.test.ts` and `*.test.tsx` files (typically in `__tests__/` directories). The suite uses Rstest and is configured in `plugin/rstest.config.ts`. Kiali frontend unit tests (`__tests__/` under `frontend/src`) are not copied into `plugin/src/kiali/` during sync. Vendored Kiali e2e trees live under `plugin/cypress/integration/kiali/` (Cypress, legacy) and `plugin/e2e/` (Playwright), both run via the commands below.

#### E2E Tests (Playwright)

**No new Cypress tests.** All new e2e coverage must be written as Playwright tests in `plugin/e2e/` (OSSMC-owned tests in `plugin/e2e/ossmc/`). The Cypress suite is frozen until cutover — see [Writing New E2E Tests](#writing-new-e2e-tests). Read [`plugin/e2e/README.md`](plugin/e2e/README.md) before writing or porting tests.

```bash
cd plugin
yarn playwright:install          # once, after yarn install
yarn playwright:run              # core-1 + core-2 (headless)
yarn playwright:run:ambient:junit # ambient + waypoint + waypoint-tracing
yarn playwright:ui               # interactive UI mode
```

**Playwright projects** mirror the Cypress run scope `(@core-1 or @core-2 or @ambient or @waypoint or @waypoint-tracing) and not @skip-ossmc`: each project greps its tag and excludes `@skip-ossmc`. Suite membership comes from the native `tag` option on `test()` (values from `e2e/utils/suite-tags.ts`), never from titles alone.

**Playwright environment variables:**

| Variable | Default | Purpose |
|----------|---------|---------|
| `PLAYWRIGHT_BASE_URL` | `http://localhost:9000` | Console URL |
| `PLAYWRIGHT_USERNAME` / `USERNAME` | `jenkins` | Console login user |
| `PLAYWRIGHT_PASSWD` / `PASSWD` | — | Console login password (required when the login form is shown) |
| `PLAYWRIGHT_AUTH_PROVIDER` / `AUTH_PROVIDER` | — | OAuth IdP to select when several are configured |
| `PLAYWRIGHT_IGNORE_HTTPS_ERRORS` | auto for `https://` | Accept self-signed console certs |

#### E2E Tests (Cypress — frozen, debugging only)

The Cypress suite is **frozen**: do not add new scenarios, feature files, or step definitions. Use these commands only to debug or fix an existing failing Cypress test (or port it to Playwright).

```bash
# Interactive mode
cd plugin && yarn cypress

# Headless (core-1 and core-2)
cd plugin && yarn cypress:run

# With JUnit reporter (for CI)
cd plugin && yarn cypress:run:junit

# Ambient mesh tests
cd plugin && yarn cypress:run:ambient
```

**Cypress tags:**

| Tag | Description |
|-----|-------------|
| `@smoke` | Smoke suite (use `TEST_GROUP="@smoke"` with `yarn cypress:run:test-group:junit`) |
| `@core-1`, `@core-2` | Core test groups (default for `yarn cypress:run`) |
| `@skip-ossmc` | Tests to skip in OSSMC context |
| `@bookinfo-app` | Requires bookinfo sample app deployed |
| `@ambient`, `@waypoint`, `@waypoint-tracing` | Ambient mesh tests (`yarn cypress:run:ambient`) |
| `@selected` | Manual selection for debugging (temporary, remove before committing) |

**Cypress environment variables:**

```bash
export CYPRESS_BASE_URL=http://localhost:9000     # Console URL (default)
export CYPRESS_OSSMC=true                         # Enabled by default in cypress.config.ts
```

### Cluster Deploy

```bash
# Quick deploy (quay latest image, requires oc login)
make deploy-plugin enable-plugin

# Undeploy
make undeploy-plugin

# Build, push, and deploy a dev image in one step (no Kiali Operator needed)
make cluster-deploy

# Build + push a dev image to the cluster registry only (does not restart/redeploy -
# run "make restart-plugin" afterward, or wait for the operator to reconcile)
make cluster-push

# Push an already-built local image to the cluster registry (skips yarn/webpack build; does not restart/redeploy - run "make restart-plugin" afterward)
make cluster-push-existing

# Check cluster status (registry info, login commands)
make cluster-status
```

---

## Development Workflows

### Local Development (with Kiali in cluster)

Requires an OpenShift cluster with Kiali deployed. Kiali must use `auth.strategy: anonymous` for local dev.

```bash
# 1. Prepare environment (installs deps, prints KIALI_URL commands)
# KIALI_URL is optional - omit it to use the console bridge's default (http://localhost:20001)
make prepare-dev-env -e KIALI_URL=route
# Or with explicit URL:
make prepare-dev-env -e KIALI_URL=https://<kiali-host>

# 2. Start plugin dev server (terminal 1)
cd plugin && yarn start

# 3. Start console bridge (terminal 2)
cd plugin && yarn start-console
```

Open http://localhost:9000 in your browser.

### Local Development (with Mock Server, no Kiali backend)

No Kiali backend in the cluster required. Uses MSW handlers to mock the Kiali API. The console bridge still requires `oc login`.

```bash
# 1. Start mock server (terminal 1)
cd plugin && yarn mock-server

# 2. Start plugin dev server (terminal 2)
cd plugin && yarn start

# 3. Start console bridge pointing to the mock server (terminal 3)
cd plugin && KIALI_URL=http://localhost:3001 yarn start-console
```

**Mock server configuration:**
- Port: `MOCK_SERVER_PORT` env var (default: 3001)
- Scenario: `REACT_APP_MOCK_SCENARIO` env var (default: `healthy`)
- Handlers: `plugin/src/kiali/mocks/handlers/`
- Scenarios: `plugin/src/kiali/mocks/scenarios.ts`

### Syncing Kiali Frontend

When the upstream Kiali UI changes need to be pulled into OSSMC:

```bash
# Sync from kiali/kiali (default: master branch)
hack/copy-frontend-src-to-ossmc.sh

# Sync from a specific branch or ref
hack/copy-frontend-src-to-ossmc.sh --source-ref v2.25.0
```

This copies `frontend/src` → `plugin/src/kiali/` (excluding `__tests__/`, `__mocks__/`, and `test-utils/`, since OSSMC does not run vendored Kiali unit tests; `mocks/` for MSW is kept), locales, Cypress tests → `plugin/cypress/integration/kiali/`, and the Playwright e2e tree → `plugin/e2e/` (rewriting a few kiali-isms for this repo; the OSSMC-owned `ossmc/` and `global-setup/` directories are not overwritten).

### Version Bumping

```bash
# Update version across Makefile, package.json, plugin-metadata.ts
hack/update-version-string.sh v2.27.0
```

---

## File Protection Rules

### Never Edit These Paths

| Path | Reason |
|------|--------|
| `plugin/src/kiali/` | Vendored from kiali/kiali. Changes belong upstream. |
| `plugin/cypress/integration/kiali/` | Vendored Cypress tests from kiali/kiali. |
| `_output/` | Build artifacts and generated files. |
| `plugin/dist/` | Build output. |
| `plugin/node_modules/` | Dependencies managed by Yarn. |

### Modify with Caution

| Path | Notes |
|------|-------|
| `plugin/console-extensions.ts` | Console extension registration — affects all plugin routes. |
| `plugin/plugin-metadata.ts` | Plugin version — updated by `hack/update-version-string.sh`. |
| `plugin/manifest.yaml` | K8s deployment — affects cluster deploys. |
| `.github/workflows/` | CI/CD pipelines — test changes carefully. |

---

## Common Patterns and Best Practices

### Adding a New Page

**Service Mesh menus (with Kiali integrated)** (`plugin/src/openshift/`):

1. Create the page component in `plugin/src/openshift/pages/` (functional `React.FC`, default export)
2. Register the route in `plugin/console-extensions.ts`
3. Add `data-test` attributes on key elements for E2E tests
4. Add i18n strings to `plugin/src/openshift/locales/*/translation.json`

**Fleet Service Mesh perspective** (`plugin/src/fleet-mesh/`):

1. Create the page component in `plugin/src/fleet-mesh/components/` (functional `React.FC`, default export)
2. Register the route in `plugin/src/fleet-mesh/fleet-mesh-extensions.ts` and add a module entry in `fleet-mesh-modules.ts`
3. Add `data-test` attributes on key elements for E2E tests
4. Add i18n strings (run `make i18n`; catalogs live under `plugin/src/openshift/locales/`)

**Istios/Kialis menus** (`plugin/src/lite/`):

1. Create the page component under `plugin/src/lite/`
2. Register the route in `plugin/src/lite/lite-extensions.ts` and add a module entry in `lite-modules.ts`
3. Add i18n strings (run `make i18n`; catalogs live under `plugin/src/openshift/locales/`)

### Adding a New Component

**Service Mesh menus (with Kiali integrated)** — create in `plugin/src/openshift/components/`.

**Fleet Service Mesh perspective** — create in `plugin/src/fleet-mesh/components/`.

**Istios/Kialis menus** — create under `plugin/src/lite/`.

For all perspectives:

1. Use PatternFly v6 components where possible
2. Style with `kialiStyle()` from typestyle
3. Use `data-test` attributes for testability

### API Calls

All API calls to Kiali go through the vendored `Api.ts` service:

- Use existing functions from `plugin/src/kiali/services/Api.ts` when possible
- API calls route through the OpenShift Console service proxy (`API_PROXY` prefix)
- New mutating calls must use `newRequest()` to ensure CSRF headers are included
- Error handling via `getErrorString()` / `getErrorDetail()`

### Working with Redux

- Store setup: `plugin/src/kiali/store/ConfigStore.ts`
- Actions: `plugin/src/kiali/actions/`
- Reducers: `plugin/src/kiali/reducers/`
- OSSMC-specific reducer: `plugin/src/openshift/utils/Reducer.ts`

**Type-safe Redux props:**

Separate `ReduxProps` from component-specific props. Sort fields alphabetically.

```typescript
type ReduxProps = {
  activeClusters: MeshCluster[];
  duration: DurationInSeconds;
  refreshInterval: IntervalInMilliseconds;
};

type MyComponentProps = ReduxProps & {
  title: string;
};
```

### i18n

Always use the `t()` function for translatable strings. Import from the OSSMC i18n module, **not** directly from `i18next`:

```typescript
// Correct — OSSMC i18n
import { useTranslation } from 'react-i18next';
const { t } = useTranslation();
const label = t('Traffic Graph');

// Wrong — direct i18next import
import { t } from 'i18next';
```

- OSSMC translations (including strings from openshift, fleet-mesh, and lite code): `plugin/src/openshift/locales/`
- Kiali translations: `plugin/src/kiali/locales/` (vendored from kiali/kiali `frontend/public/locales/` on sync)
- English catalogs under `locales/en/` are generated locally for reference and are gitignored; commit translated catalogs only.

**When to regenerate catalogs:** Translation files are **not** updated during `yarn start`, `yarn build`, pre-commit, or container image builds (aligned with [kiali/kiali](https://github.com/kiali/kiali) after [#10635](https://github.com/kiali/kiali/pull/10635)). Run the parser manually when adding or changing `t()` strings, before release, or after syncing Kiali frontend sources:

- `make i18n` from the repository root, or
- `cd plugin && yarn i18n` (`yarn i18n:kiali` / `yarn i18n:openshift` for a single tree)

---

## Writing New E2E Tests

**Do not write new Cypress tests.** All new e2e coverage goes into `plugin/e2e/` as Playwright tests. The Cypress suite under `plugin/cypress/` is frozen until cutover — existing Cypress tests may be fixed in place only to keep CI green, or better, ported to Playwright.

Before writing tests, read [`plugin/e2e/README.md`](plugin/e2e/README.md). It documents the layout, the sync relationship with kiali/kiali, the run commands, and the environment variables.

### Where Tests Go

- **OSSMC-owned tests** — `plugin/e2e/ossmc/tests/` (specs), `plugin/e2e/ossmc/pages/` (page objects), `plugin/e2e/ossmc/utils/` (console auth, console routes, hack-scripts, kialiUrl adapter). This is where new OSSMC-specific coverage goes.
- **Vendored kiali tests** — `plugin/e2e/tests/`, `plugin/e2e/pages/`, `plugin/e2e/utils/`, `plugin/e2e/fixtures/`. Synced from kiali/kiali `frontend/e2e/` via `hack/copy-frontend-src-to-ossmc.sh`. **Do not edit directly** — changes belong in the kiali/kiali repo.
- **Auth setup** — `plugin/e2e/global-setup/auth.setup.ts` (OSSMC-owned): OpenShift Console OAuth login, persists `storageState` for the suite projects.

### Step 1: Write the Spec

Create a spec in `plugin/e2e/ossmc/tests/`, using the shared fixtures and page objects:

```typescript
// plugin/e2e/ossmc/tests/my-feature.spec.ts
import { test } from '../fixtures/ossmcFixtures';
import { core1 } from '../../utils/suite-tags';

test.describe('My feature', () => {
  test.beforeEach(async ({ ossmcSidebarPage }) => {
    await ossmcSidebarPage.open();
  });

  test('User sees the widget panel', core1, async ({ ossmcSidebarPage }) => {
    await ossmcSidebarPage.navigateTo('Overview');
    await expect(ossmcSidebarPage.page.getByTestId('widget-panel')).toBeVisible();
  });
});
```

### Step 2: Tag the Suite

Use Playwright's native `tag` option with values from `e2e/utils/suite-tags.ts` (`core1`, `core2`, ambient/waypoint tags). Projects grep these tags and exclude `@skip-ossmc`. Never embed suite membership only in test titles.

### Step 3: Follow the Kiali Playwright Conventions

The vendored tree follows the kiali/kiali Playwright conventions, and OSSMC-owned code must too:

- Trust auto-wait — no `waitForTimeout`, no retry loops, no Cypress patterns
- Web-first assertions (`await expect(locator).…`)
- `getByRole` / `getByTestId` selectors (`testIdAttribute` is `data-test`), not PF internal classes or DOM structure
- Console-specific navigation goes through the `console-routes.ts` / `kialiUrl.ts` adapters, never hard-coded standalone `/console/` paths

### Step 4: Run and Validate

Point the suite at an OpenShift Console serving the plugin (e.g. `make start` + `make start-console`, default `http://localhost:9000`), then:

```bash
cd plugin
yarn playwright:install                              # once
yarn playwright:test --grep "widget panel"           # single test
yarn playwright:ui                                   # interactive UI mode (watch, trace, locator picker)
yarn playwright:run                                  # core-1 + core-2, as CI runs them
```

`yarn playwright:ui` is the debugging workhorse: re-runs on save, shows the action log, and lets you copy working locator expressions directly.

### Maintaining Existing Cypress Tests (frozen)

The Cypress suite under `plugin/cypress/` is frozen — do not add scenarios, feature files, or step definitions. To debug an existing failing Cypress test, use the commands in [E2E Tests (Cypress — frozen, debugging only)](#e2e-tests-cypress--frozen-debugging-only); to add equivalent coverage, write a Playwright test as described above.

---

## Troubleshooting

### "Module not found" or TypeScript path alias errors

Check that `tsconfig.json` path aliases match. OSSMC uses aliases like `store/...`, `types/...`, `config/...` that resolve into `plugin/src/kiali/`. Webpack resolves these in `webpack.config.ts`.

### Console bridge fails to start (`yarn start-console`)

- Ensure `oc login` is active and the cluster token is valid
- Ensure the console bridge binary is present (downloaded by `yarn start-console` on first run)
- Check that the `KIALI_URL` environment variable points to an accessible Kiali instance when running `yarn start-console`

### Pre-commit hook reformats files

This is expected. `pretty-quick --staged` runs Prettier on staged files automatically. If a commit fails due to formatting changes, re-stage and commit again:

```bash
git add -u && git commit
```

### Vendored files appear in `git diff`

If `plugin/src/kiali/`, `plugin/cypress/integration/kiali/`, or the vendored subdirectories of `plugin/e2e/` show up with changes, someone likely ran `hack/copy-frontend-src-to-ossmc.sh`. These changes should be committed as a separate "sync Kiali frontend" commit.

### Legacy Cypress tests fail with "element not found"

- Ensure selectors use `[data-test="..."]` attributes, not CSS classes or DOM structure
- Check whether the element is within an iframe (iframes are not accessible by default in Cypress)
- Add `{ timeout: 30000 }` for elements that load asynchronously

---

## Quick Command Reference

| Task | Command |
|------|---------|
| Install dependencies | `cd plugin && yarn install` |
| Build | `cd plugin && yarn build` |
| Dev server | `make start` (or: `cd plugin && yarn start`) |
| Console bridge | `make start-console` (or: `cd plugin && yarn start-console`) |
| Mock server | `cd plugin && yarn mock-server` |
| Lint | `cd plugin && yarn lint` |
| Format | `cd plugin && yarn prettier` |
| Type check | `make typecheck` (or: `cd plugin && yarn tsc --noEmit`) |
| Unit tests | `make test` (or: `cd plugin && yarn test`) |
| Extract i18n strings | `make i18n` (or `cd plugin && yarn i18n`) |
| Playwright (headless, core-1 + core-2) | `cd plugin && yarn playwright:run` |
| Playwright (interactive UI mode) | `cd plugin && yarn playwright:ui` |
| Playwright (single test) | `cd plugin && yarn playwright:test --grep "<test name>"` |
| Playwright (ambient suites) | `cd plugin && yarn playwright:run:ambient:junit` |
| Legacy Cypress (frozen — debugging only) | `cd plugin && yarn cypress:run` |
| Container image build | `make build-plugin-image` |
| Deploy to cluster (quay.io latest image) | `make deploy-plugin enable-plugin` |
| Build, push, and deploy a dev image (no operator) | `make cluster-deploy` |
| Build and push a dev image only (pairs with the operator, or `make restart-plugin`) | `make cluster-push` |
| Push an already-built dev image only (skips build; run `make restart-plugin` afterward) | `make cluster-push-existing` |
| Undeploy | `make undeploy-plugin` |
| Sync Kiali frontend | `hack/copy-frontend-src-to-ossmc.sh` |
| Bump version | `hack/update-version-string.sh vX.Y.Z` |
| Prepare dev environment | `make prepare-dev-env -e KIALI_URL=route` |

---

## Creating Pull Requests

> These steps require Kiali organization membership. Skip if you don't
> have org access.

### Fork Workflow

**NEVER push feature branches directly to the upstream `kiali/openshift-servicemesh-plugin` (or any `kiali/*`) repository.** Always push to the developer's personal fork and create PRs from there. Before pushing, run `git remote -v` to identify which remote is the fork (the one with the developer's username) and which is upstream (`kiali/*`). If no fork remote exists, ask the user.

### Project Management

Every PR must be added to the Kiali GitHub Project with the correct
status and assignee.

After creating a PR:

1. **Set assignee:**

```bash
gh pr edit <PR_NUMBER> --repo <REPO> --add-assignee <USER>
```

2. **Add to project:**

```bash
gh project list --owner kiali --format json
gh project item-add <PROJECT_NUMBER> --owner kiali --url <PR_URL> --format json
```

3. **Set the project status** based on PR state:
   - **Draft PR**: set status to "In progress"
   - **Ready for review PR**: set status to "In review"

To set status, retrieve the field metadata and item ID, then update:

```bash
gh project field-list <PROJECT_NUMBER> --owner kiali --format json
gh project item-edit \
  --project-id <PROJECT_ID> \
  --id <ITEM_ID> \
  --field-id <STATUS_FIELD_ID> \
  --single-select-option-id <OPTION_ID>
```

4. **Ask for reviewer(s):**

Ask the user who should review the PR. Then request the chosen reviewers:

```bash
gh pr edit <PR_NUMBER> --repo <REPO> --add-reviewer <REVIEWER1> --add-reviewer <REVIEWER2>
```

---

## Important Reminders

Before submitting a PR, verify:

1. **Lint passes**: `cd plugin && yarn lint` reports no errors
2. **Build succeeds**: `cd plugin && yarn build` completes without errors
3. **Vendored code is untouched**: No modifications inside `plugin/src/kiali/`, `plugin/cypress/integration/kiali/`, or the vendored subdirectories of `plugin/e2e/` (`tests/`, `pages/`, `utils/`, `fixtures/`)
4. **New strings are extracted**: If you added user-facing text, run `make i18n` and commit updated locale JSON
5. **E2E selectors use `data-test`**: Not CSS classes or DOM structure. New e2e tests are Playwright tests in `plugin/e2e/ossmc/` — never new Cypress tests
6. **No `var` declarations**: Use `const` or `let`
7. **Export conventions**: Default exports only for page components (SDK requirement); named exports everywhere else
8. **Comments explain "why"**: Remove any comments that restate what the code does
9. **Import order is correct**: External → path aliases → relative, separated by blank lines
10. **Formatting is clean**: Prettier runs automatically on commit, but verify with `yarn prettier` if in doubt

---

## Skills

- **[Track OSSM-ACM Addon Controller Backend Issues](.claude/skills/track-ossm-acm-addon-backend-issues/SKILL.md)** — Analyze open multicluster-mesh-addon controller issues for fleet-mesh plugin impact and create or update tracking issues in kiali/openshift-servicemesh-plugin (or kiali/kiali when Kiali server code is affected). Run periodically (e.g., when new addon controller issues are filed or before sprint planning).

---

## Additional Resources

- [OSSMC README](README.md) — Quick-start guide and feature overview
- [Kiali Documentation](https://kiali.io/docs/) — Upstream Kiali concepts and architecture
- [OpenShift Console Dynamic Plugins](https://github.com/openshift/console/tree/master/frontend/packages/console-dynamic-plugin-sdk) — SDK reference for dynamic plugin development
- [PatternFly v6](https://www.patternfly.org/) — UI component library
- [Playwright](https://playwright.dev/) — E2E testing framework (all new e2e tests)
- [Cypress Cucumber Preprocessor](https://github.com/badeball/cypress-cucumber-preprocessor) — BDD framework for the legacy (frozen) Cypress suite
- [typestyle](https://typestyle.github.io/) — CSS-in-JS library used for component styles
- [Code Reviewer Plugin](https://github.com/openshift-service-mesh/ci-utils/tree/main/plugins/code-reviewer) — Source and docs for the AI code review pipeline
