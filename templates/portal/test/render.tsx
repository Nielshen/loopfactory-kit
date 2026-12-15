import { render } from '@testing-library/react';
import axe from 'axe-core';
import type { MockUser } from '@/data/mock';
import { MockConsole } from '@/demo';

/** Renders the whole console on a fresh mock source at a hash route, signed in as `user`. */
export function renderConsole(hash: string = '#/', user: MockUser = 'mara') {
  window.location.hash = hash;
  return render(<MockConsole user={user} />);
}

/** axe-core violations in the document. Contrast is held by the tokens' own test. */
export async function a11yViolations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}
