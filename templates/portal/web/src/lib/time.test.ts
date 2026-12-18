import { describe, expect, test } from 'bun:test';
import { money, number } from './format';
import { ago, at, day, endsIn, since } from './time';

const NOW = new Date(2026, 11, 18, 14, 30).getTime();
const before = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const after = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

describe('relative times, through Intl', () => {
  test.each([
    [0, 'gerade eben'],
    [12, 'vor 12 Min.'],
    [3 * 60, 'vor 3 Std.'],
    [24 * 60, 'gestern'],
    [2 * 24 * 60, 'vorgestern'],
    [4 * 24 * 60, 'vor 4 Tagen'],
  ])('%d minutes ago is %s', (minutes, text) => {
    expect(ago(before(minutes), NOW)).toBe(text);
  });

  test('when something ends', () => {
    expect(endsIn(after(45), NOW)).toBe('endet in 45 Min.');
    expect(endsIn(after(5 * 60), NOW)).toBe('endet in 5 Std.');
  });
});

describe('dates and numbers in de-DE', () => {
  test('a day, a time today, a time before', () => {
    const yesterday = new Date(2026, 11, 17, 9, 5).toISOString();
    expect(day(yesterday)).toBe('17.12.');
    expect(at(before(30), NOW)).toBe('14:00');
    expect(at(yesterday, NOW)).toBe('17.12.');
    expect(since(yesterday, NOW)).toBe('17.12. 09:05');
  });

  test('numbers and amounts', () => {
    expect(number(1234.5, 1)).toBe('1.234,5');
    expect(number(0.756, 2)).toBe('0,76');
    expect(money(1200, 'EUR')).toBe('1.200\u00a0€');
  });
});
