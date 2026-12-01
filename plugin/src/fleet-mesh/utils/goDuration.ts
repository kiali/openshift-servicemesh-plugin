// Matches the amount/unit pairs of a Go duration string, e.g. "1440h0m0s".
const GO_DURATION_PAIR = /(-?)(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g;

const NS_PER_UNIT: Record<string, number> = { h: 3.6e12, m: 6e10, s: 1e9, ms: 1e6, us: 1e3, µs: 1e3, ns: 1 };

/**
 * Formats a Go duration string (as serialized for metav1.Duration fields like
 * a Certificate's spec.duration) into a compact human form: whole days ("60d"),
 * hours ("72h"), minutes ("90m"), or seconds ("45s"). Values that are not
 * whole multiples keep the largest exact unit; anything unparseable is
 * returned as-is so unknown backend formats stay readable.
 */
export function formatGoDuration(value: string | undefined): string | undefined {
  if (!value) return undefined;

  let nanoseconds = 0;
  let matched = false;
  for (const [, sign, amount, unit] of value.matchAll(GO_DURATION_PAIR)) {
    matched = true;
    nanoseconds += Number(amount) * NS_PER_UNIT[unit] * (sign === '-' ? -1 : 1);
  }
  if (!matched) return value;

  const seconds = nanoseconds / 1e9;
  if (seconds !== 0 && Number.isInteger(seconds)) {
    if (seconds % 86400 === 0) return `${seconds / 86400}d`;
    if (seconds % 3600 === 0) return `${seconds / 3600}h`;
    if (seconds % 60 === 0) return `${seconds / 60}m`;
    return `${seconds}s`;
  }
  return value;
}
