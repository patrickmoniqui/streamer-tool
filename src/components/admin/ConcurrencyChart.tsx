import type { ConcurrencyPoint, DashboardRange } from '../../lib/adminAnalytics';
import { TimeSeriesChart, type ChartSeries, type TimePoint } from './TimeSeriesChart';

export { formatBucket } from './TimeSeriesChart';

const SERIES: readonly ChartSeries[] = [
  { key: 'overlays', label: 'Live overlays', unit: 'overlays', className: 'is-overlays' },
  { key: 'owners', label: 'Live streamers', unit: 'streamers', className: 'is-owners' },
];

export function ConcurrencyChart({
  points,
  bucketMs,
  range,
  rangeMs,
  endAt,
}: {
  points: ConcurrencyPoint[];
  bucketMs: number;
  range: DashboardRange;
  rangeMs: number;
  endAt: number;
}) {
  return (
    <TimeSeriesChart
      points={points as unknown as TimePoint[]}
      series={SERIES}
      areaKey="overlays"
      bucketMs={bucketMs}
      range={range}
      rangeMs={rangeMs}
      endAt={endAt}
      ariaLabel={`Live overlays and live streamers over the last ${range}. Peak ${Math.max(0, ...points.map((point) => point.overlays))} overlays.`}
      emptyText="No samples in this range yet. The Worker records one every minute once the cron trigger is deployed."
      aggregateNote="Peak in this interval"
    />
  );
}
