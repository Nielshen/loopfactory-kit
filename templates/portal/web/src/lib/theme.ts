import { useCallback, useState } from 'react';

/** System follows the device; Hell and Dunkel override it. */
export type ThemeChoice = 'system' | 'light' | 'dark';

export const THEME_CHOICES: readonly { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Hell' },
  { id: 'dark', label: 'Dunkel' },
];

const KEY = 'loopfactory.theme';

function isChoice(value: string | null): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** The stored choice, System when there is none or storage is blocked. */
export function storedTheme(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(KEY);
    return isChoice(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

/**
 * Sets the class the tokens read: `dark` applies dark, `light` forces light
 * even when the system prefers dark, none follows the system.
 */
export function applyTheme(choice: ThemeChoice, root: HTMLElement = document.documentElement): void {
  root.classList.remove('light', 'dark');
  if (choice !== 'system') root.classList.add(choice);
}

/** The current choice and a setter that applies and remembers it. */
export function useTheme(): [ThemeChoice, (choice: ThemeChoice) => void] {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme);
  const choose = useCallback((next: ThemeChoice) => {
    applyTheme(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // Private mode: the choice holds until the page reloads.
    }
    setChoice(next);
  }, []);
  return [choice, choose];
}
