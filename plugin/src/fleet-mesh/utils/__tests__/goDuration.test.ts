import { formatGoDuration } from '../goDuration';

describe('formatGoDuration', () => {
  it('returns undefined for missing values', () => {
    expect(formatGoDuration(undefined)).toBeUndefined();
    expect(formatGoDuration('')).toBeUndefined();
  });

  it('formats whole days', () => {
    expect(formatGoDuration('1440h0m0s')).toBe('60d');
    expect(formatGoDuration('360h0m0s')).toBe('15d');
    expect(formatGoDuration('24h0m0s')).toBe('1d');
  });

  it('formats whole hours that are not whole days', () => {
    expect(formatGoDuration('25h0m0s')).toBe('25h');
  });

  it('formats whole minutes', () => {
    expect(formatGoDuration('90m0s')).toBe('90m');
  });

  it('formats whole seconds', () => {
    expect(formatGoDuration('45s')).toBe('45s');
  });

  it('handles negative durations', () => {
    expect(formatGoDuration('-1440h0m0s')).toBe('-60d');
  });

  it('returns the raw value when it is not a Go duration', () => {
    expect(formatGoDuration('forever')).toBe('forever');
  });

  it('returns the raw value for totals it cannot compact to a whole unit', () => {
    expect(formatGoDuration('1.5s')).toBe('1.5s');
  });
});
