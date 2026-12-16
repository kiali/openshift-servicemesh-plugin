import { memo, useMemo } from 'react';
import { ChartDonut, ChartLegend } from '@patternfly/react-charts/victory';
import { useKialiTranslation } from 'utils/I18nUtils';

export interface StatusCounts {
  degraded: number;
  failure: number;
  healthy: number;
  notReady: number;
  unknown: number;
}

interface StatusDonutChartProps {
  counts: StatusCounts;
  subtitle: string;
}

// Worst-first ordering: Failure, Degraded, Healthy, Not Ready, Unknown.
const colorScale = [
  'var(--pf-v6-chart-color-red-100, #c9190b)',
  'var(--pf-v6-chart-color-orange-300, #f4c145)',
  'var(--pf-v6-chart-color-green-300, #4cb140)',
  'var(--pf-v6-chart-color-blue-300, #2b9af3)',
  'var(--pf-v6-chart-color-black-300, #d2d2d2)'
];

export const StatusDonutChart = memo<StatusDonutChartProps>(({ counts, subtitle }) => {
  const { t } = useKialiTranslation();
  const total = counts.failure + counts.degraded + counts.healthy + counts.notReady + counts.unknown;

  const data = useMemo(
    () => [
      { x: t('Failure'), y: counts.failure },
      { x: t('Degraded'), y: counts.degraded },
      { x: t('Healthy'), y: counts.healthy },
      { x: t('Not Ready'), y: counts.notReady },
      { x: t('Unknown'), y: counts.unknown }
    ],
    [counts.failure, counts.degraded, counts.healthy, counts.notReady, counts.unknown, t]
  );

  const legendData = useMemo(
    () => [
      { name: t('{{count}} Failure', { count: counts.failure }) },
      { name: t('{{count}} Degraded', { count: counts.degraded }) },
      { name: t('{{count}} Healthy', { count: counts.healthy }) },
      { name: t('{{count}} Not Ready', { count: counts.notReady }) },
      { name: t('{{count}} Unknown', { count: counts.unknown }) }
    ],
    [counts.failure, counts.degraded, counts.healthy, counts.notReady, counts.unknown, t]
  );

  return (
    <div style={{ width: '100%' }}>
      <ChartDonut
        colorScale={colorScale}
        constrainToVisibleArea
        data={data}
        height={120}
        legendComponent={
          <ChartLegend
            style={{
              labels: { fontSize: 12 }
            }}
            symbolSpacer={8}
          />
        }
        legendData={legendData}
        legendOrientation="vertical"
        legendPosition="right"
        padding={{ bottom: 10, left: 10, right: 140, top: 10 }}
        subTitle={subtitle}
        title={String(total)}
        width={350}
      />
    </div>
  );
});
StatusDonutChart.displayName = 'StatusDonutChart';
