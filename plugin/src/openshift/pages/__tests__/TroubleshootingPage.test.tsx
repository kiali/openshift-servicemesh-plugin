import { configure, fireEvent, render, screen } from '@testing-library/react';
import { rs } from '@rstest/core';
import * as React from 'react';

configure({ testIdAttribute: 'data-test' });

const useFlag = rs.hoisted(() => rs.fn());
const useResolvedExtensions = rs.hoisted(() => rs.fn());
const setRouterBasename = rs.hoisted(() => rs.fn());
const useInitKialiListeners = rs.hoisted(() => rs.fn());
const openAIChatCalls = rs.hoisted(() => [] as unknown[][]);

rstest.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  useFlag,
  useResolvedExtensions
}));

rstest.mock('react-router', () => ({
  useLocation: () => ({ pathname: '/ossmconsole/troubleshooting' })
}));

rstest.mock('../../utils/KialiIntegration', () => ({
  setRouterBasename,
  useInitKialiListeners
}));

rstest.mock('openshift/components/KialiContainer', () => ({
  KialiContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-test="kiali-container">{children}</div>
  )
}));

// Capture whether OSSMC wired Lightspeed openAIChat into the Kiali page.
rstest.mock('pages/Troubleshooting/TroubleshootingPage', () => ({
  TroubleshootingPage: ({ openAIChat }: { openAIChat?: (...args: unknown[]) => void }) => (
    <div data-test="troubleshooting-page">
      <span data-test="has-open-ai-chat">{String(Boolean(openAIChat))}</span>
      {openAIChat ? (
        <button
          data-test="ai-troubleshooting-fix-with-ai"
          onClick={() => {
            openAIChatCalls.push(['fix-prompt']);
            openAIChat('fix-prompt');
          }}
          type="button"
        >
          Fix it with AI
        </button>
      ) : null}
    </div>
  )
}));

import TroubleshootingPageOSSMC from '../TroubleshootingPage';

const lightspeedProvider = rs.fn(() => {
  const openAIChat = (...args: unknown[]): void => {
    openAIChatCalls.push(args);
  };
  return openAIChat;
});

describe('TroubleshootingPageOSSMC', () => {
  beforeEach(() => {
    openAIChatCalls.length = 0;
    useFlag.mockReset();
    useResolvedExtensions.mockReset();
    lightspeedProvider.mockClear();
    setRouterBasename.mockClear();
    useInitKialiListeners.mockClear();
  });

  it('does not wire Fix it with AI when Lightspeed flag is off', () => {
    useFlag.mockReturnValue(false);
    useResolvedExtensions.mockReturnValue([
      [{ type: 'console.action/provider', properties: { contextId: 'ols-open-handler', provider: lightspeedProvider } }],
      true
    ]);

    render(<TroubleshootingPageOSSMC />);

    expect(screen.getByTestId('troubleshooting-page')).toBeTruthy();
    expect(screen.getByTestId('has-open-ai-chat').textContent).toBe('false');
    expect(screen.queryByTestId('ai-troubleshooting-fix-with-ai')).toBeNull();
    expect(lightspeedProvider).not.toHaveBeenCalled();
    expect(setRouterBasename).toHaveBeenCalledWith('/ossmconsole/troubleshooting');
    expect(useInitKialiListeners).toHaveBeenCalled();
  });

  it('does not wire Fix it with AI when Lightspeed is on but OLS handler is missing', () => {
    useFlag.mockReturnValue(true);
    useResolvedExtensions.mockReturnValue([[], true]);

    render(<TroubleshootingPageOSSMC />);

    expect(screen.getByTestId('has-open-ai-chat').textContent).toBe('false');
    expect(screen.queryByTestId('ai-troubleshooting-fix-with-ai')).toBeNull();
    expect(lightspeedProvider).not.toHaveBeenCalled();
  });

  it('wires Fix it with AI when Lightspeed is active and OLS handler is resolved', () => {
    useFlag.mockReturnValue(true);
    useResolvedExtensions.mockReturnValue([
      [{ type: 'console.action/provider', properties: { contextId: 'ols-open-handler', provider: lightspeedProvider } }],
      true
    ]);

    render(<TroubleshootingPageOSSMC />);

    expect(screen.getByTestId('has-open-ai-chat').textContent).toBe('true');
    const fixButton = screen.getByTestId('ai-troubleshooting-fix-with-ai');
    expect(fixButton).toBeTruthy();
    expect(lightspeedProvider).toHaveBeenCalled();

    fireEvent.click(fixButton);
    expect(openAIChatCalls).toContainEqual(['fix-prompt']);
  });
});
