import { render } from '@testing-library/react';
import axe from 'axe-core';
import { Console } from '@/console';
import { createMockSource } from '@/data/mock';
import { SourceProvider } from '@/data/source';

/** Renders the whole console on a fresh mock source at a hash route. */
export function renderConsole(hash: string = '#/') {
  window.location.hash = hash;
  return render(
    <SourceProvider source={createMockSource()}>
      <Console />
    </SourceProvider>,
  );
}

/** axe-core violations in the document. Contrast is held by the tokens' own test. */
export async function a11yViolations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}
