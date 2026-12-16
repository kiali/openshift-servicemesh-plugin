import { render, screen } from '@testing-library/react';
import { StatusDonutChart } from '../StatusDonutChart';

describe('StatusDonutChart', () => {
  it('renders the donut chart with correct data', () => {
    render(
      <StatusDonutChart counts={{ failure: 0, degraded: 0, healthy: 3, notReady: 1, unknown: 0 }} subtitle="total" />
    );
    expect(screen.getByTestId('chart-donut')).toBeInTheDocument();
    expect(screen.getByTestId('chart-donut')).toHaveAttribute('data-title', '4');
    expect(screen.getByTestId('chart-donut')).toHaveAttribute('data-subtitle', 'total');
  });

  it('renders segment data for each status category in Kiali order', () => {
    render(
      <StatusDonutChart counts={{ failure: 2, degraded: 1, healthy: 5, notReady: 2, unknown: 1 }} subtitle="total" />
    );
    expect(screen.getByTestId('donut-segment-Failure')).toHaveTextContent('Failure: 2');
    expect(screen.getByTestId('donut-segment-Degraded')).toHaveTextContent('Degraded: 1');
    expect(screen.getByTestId('donut-segment-Healthy')).toHaveTextContent('Healthy: 5');
    expect(screen.getByTestId('donut-segment-Not Ready')).toHaveTextContent('Not Ready: 2');
    expect(screen.getByTestId('donut-segment-Unknown')).toHaveTextContent('Unknown: 1');
    // Worst-first ordering: the Failure arc is the first rendered segment.
    const segments = screen.getByTestId('chart-donut').querySelectorAll('[data-testid^="donut-segment-"]');
    expect(segments[0]).toHaveAttribute('data-testid', 'donut-segment-Failure');
  });

  it('shows zero total when all counts are zero', () => {
    render(
      <StatusDonutChart counts={{ failure: 0, degraded: 0, healthy: 0, notReady: 0, unknown: 0 }} subtitle="total" />
    );
    expect(screen.getByTestId('chart-donut')).toHaveAttribute('data-title', '0');
  });
});
