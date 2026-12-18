import { describe, expect, test } from 'bun:test';
import { fullJitter, retryAfterMs } from '@/common/retry';

describe('fullJitter', () => {
  test('draws from 0 up to the doubled base, capped', () => {
    expect(fullJitter(0, () => 0)).toBe(0);
    expect(fullJitter(0, () => 0.999)).toBe(299);
    expect(fullJitter(1, () => 0.5)).toBe(300);
    expect(fullJitter(10, () => 0.999)).toBe(2997);
  });
});

describe('retryAfterMs', () => {
  const now = Date.UTC(2026, 9, 21, 7, 28, 0);

  test('reads whole seconds', () => {
    expect(retryAfterMs('0', now)).toBe(0);
    expect(retryAfterMs(' 120 ', now)).toBe(120_000);
  });

  test('reads an HTTP date, a past one as 0', () => {
    expect(retryAfterMs('Wed, 21 Oct 2026 07:28:05 GMT', now)).toBe(5000);
    expect(retryAfterMs('Wed, 21 Oct 2026 07:27:00 GMT', now)).toBe(0);
  });

  test('reads the RFC 850 and asctime forms, asctime as UTC', () => {
    expect(retryAfterMs('Wednesday, 21-Oct-26 07:28:05 GMT', now)).toBe(5000);
    expect(retryAfterMs('Wed Oct 21 07:28:05 2026', now)).toBe(5000);
  });

  test('is null when absent or unreadable', () => {
    for (const value of [null, '', '-1', '1.5', '2026-10-21', 'soon', '1234567890', 'Wed, kein Datum']) {
      expect(retryAfterMs(value, now)).toBeNull();
    }
  });
});
