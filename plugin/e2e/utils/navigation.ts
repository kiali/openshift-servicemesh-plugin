import { expect, type Page } from '@playwright/test';

import { getKialiConfig } from './kialiConfig';
import { kialiUrl } from './kialiUrl';
import { waitForLoadingComplete } from './transition';

type ConfigBody = {
  kialiFeatureFlags?: {
    uiDefaults?: {
      list?: {
        showIncludeToggles?: boolean;
      };
    };
  };
};

/** Mirror Cypress list-page setup: force include toggles on without route.fetch() per request (OSSMC proxy). */
const withShowIncludeToggles = (config: ConfigBody): ConfigBody => {
  const body = structuredClone(config);
  if (!body.kialiFeatureFlags) {
    body.kialiFeatureFlags = {};
  }
  if (!body.kialiFeatureFlags.uiDefaults) {
    body.kialiFeatureFlags.uiDefaults = {};
  }
  if (!body.kialiFeatureFlags.uiDefaults.list) {
    body.kialiFeatureFlags.uiDefaults.list = {};
  }
  body.kialiFeatureFlags.uiDefaults.list.showIncludeToggles = true;
  return body;
};

/** Assert pathname (web_root-aware) — Playwright `toHaveURL` matches the full URL including query params. */
export const expectPathname = async (page: Page, pattern: RegExp): Promise<void> => {
  await expect.poll(() => new URL(page.url()).pathname).toMatch(pattern);
};

export type GotoConsolePageOptions = {
  /** When false, navigate only — use before asserting loading states with mocked/slow APIs. */
  waitForLoad?: boolean;
};

/**
 * Navigate to a Kiali console page.
 * Default `refresh=0` (Pause) avoids background refresh during tests; pass `refresh` in `query` to override.
 */
export const gotoConsolePage = async (
  page: Page,
  pagePath: string,
  query: Record<string, string> = {},
  options: GotoConsolePageOptions = {}
): Promise<void> => {
  const params = new URLSearchParams({ refresh: '0', ...query });
  const url = kialiUrl(`/console/${pagePath}?${params.toString()}`);
  await page.goto(url);
  if (options.waitForLoad !== false) {
    await waitForLoadingComplete(page);
  }
};

/**
 * Navigate to a list page with include-toggles enabled via `/api/config` rewrite.
 * OSSMC-safe: leading `**` matches proxy-prefixed API paths.
 */
export const gotoListPage = async (page: Page, pagePath: string, query: Record<string, string> = {}): Promise<void> => {
  const configBody = withShowIncludeToggles((await getKialiConfig(page.request)) as ConfigBody);

  await page.route('**/api/config', async route => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      contentType: 'application/json',
      json: configBody
    });
  });

  await gotoConsolePage(page, pagePath, query);
  await page.locator('#filter-selection').waitFor({ state: 'visible', timeout: 30_000 });
};
