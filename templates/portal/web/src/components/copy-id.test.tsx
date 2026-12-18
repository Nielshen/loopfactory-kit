import { afterEach, describe, expect, test } from 'bun:test';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { a11yViolations, fakeClock, renderInRuntime } from '../../test/render';
import { COPIED_MS, CopyId, shortDigest, shortSha } from './copy-id';

const SHA = '85b0f53fb13804d2778f3f8c09cbb7e88374fafa';
const DIGEST = 'sha256:4f1c2a9e0b7d3c5a6e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d';

let copied: string[] = [];

/** A user, and a clipboard that records: after `setup()`, which brings a clipboard of its own. */
function user() {
  const it = userEvent.setup();
  copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } });
  return it;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('CopyId', () => {
  test('shows the short form and copies the whole id', async () => {
    const actor = user();
    renderInRuntime(
      <main>
        <CopyId label="Commit" value={SHA} short={shortSha(SHA)} />
      </main>,
    );
    expect(screen.getByText('85b0f53').getAttribute('title')).toBe(SHA);
    await actor.click(screen.getByRole('button', { name: 'Commit 85b0f53 kopieren' }));
    expect(copied).toEqual([SHA]);
    expect(await screen.findByText('Commit kopiert')).toBeTruthy();
    expect(await a11yViolations()).toEqual([]);
  });

  test('says "kopiert" for two seconds, on the runtime clock', async () => {
    const actor = user();
    const time = fakeClock();
    renderInRuntime(<CopyId label="Digest" value={DIGEST} short={shortDigest(DIGEST)} />, { clock: time.clock });
    await actor.click(screen.getByRole('button', { name: /^Digest .* kopieren$/ }));
    expect(await screen.findByText('Digest kopiert')).toBeTruthy();
    await act(() => time.advance(COPIED_MS - 1));
    expect(screen.queryByText('Digest kopiert')).toBeTruthy();
    await act(() => time.advance(1));
    expect(screen.queryByText('Digest kopiert')).toBeNull();
  });

  test('a browser without a clipboard says that copying failed', async () => {
    const actor = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    renderInRuntime(<CopyId label="Commit" value={SHA} short={shortSha(SHA)} />);
    await actor.click(screen.getByRole('button', { name: 'Commit 85b0f53 kopieren' }));
    expect(screen.queryByText('Commit kopiert')).toBeNull();
    expect(screen.getByText('Kopieren nicht möglich · bitte von Hand markieren')).toBeTruthy();
  });

  test('short forms: 7 characters of a commit, the algorithm and 12 hex digits of a digest', () => {
    expect(shortSha(SHA)).toBe('85b0f53');
    expect(shortDigest(DIGEST)).toBe('sha256:4f1c2a9e0b7d');
    expect(shortDigest('4f1c2a9e0b7d3c5a')).toBe('sha256:4f1c2a9e0b7d');
  });
});
