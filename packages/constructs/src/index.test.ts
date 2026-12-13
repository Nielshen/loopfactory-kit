import { expect, test } from 'bun:test';
import { PACKAGE_NAME } from './index.ts';

test('exports its package name', () => {
  expect(PACKAGE_NAME).toBe('@loopfactory/constructs');
});
