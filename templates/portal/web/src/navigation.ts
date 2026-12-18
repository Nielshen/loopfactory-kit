/**
 * What the top navigation and the gear "Verwaltung" hold. An entry shows
 * only when the session lists its feature: the component names the screens
 * that have a source, so a screen without one never appears, and its route
 * is not found. Modules and extensions are switched on here as well and
 * disappear when they are taken out. Nothing is labelled "module" in the
 * console.
 */
import type { IconName } from '@/components/icons';
import { href, type Route } from '@/router';

export type Place = 'top' | 'verwaltung';

export interface NavEntry {
  /** The route segment: `/<id>` on top, `/verwaltung/<id>` behind the gear. */
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly place: Place;
  /** Core is always there; a module or an extension is switched on in this file. */
  readonly origin: 'core' | 'module' | 'extension';
  /** One line: the tooltip and the empty state's text. */
  readonly summary: string;
  /** The session feature that switches it on; the component lists it only when it has a source. */
  readonly feature: string;
  /** For an extension: the app that brings it. */
  readonly app?: string;
}

export const NAVIGATION: readonly NavEntry[] = [
  { id: 'chat', label: 'Chat', icon: 'chat', place: 'top', origin: 'core', feature: 'chat', summary: 'Offen und alle Kanäle' },
  { id: 'projekte', label: 'Projekte', icon: 'apps', place: 'top', origin: 'core', feature: 'projects', summary: 'Plattform und Apps' },
  // A standard module: customer files in object storage (`@loopfactory/files`).
  {
    id: 'dateien',
    label: 'Dateien',
    icon: 'file',
    place: 'top',
    origin: 'module',
    feature: 'files',
    summary: 'Dateien der Organisation: hochladen, herunterladen, löschen. Direkt in den Objektspeicher, mit Kontingent.',
  },
  // An extension: a customer's app adds its own page to the top navigation.
  {
    id: 'bestellungen',
    label: 'Bestellungen',
    icon: 'box',
    place: 'top',
    origin: 'extension',
    app: 'shop',
    feature: 'shop.orders',
    summary: 'Die Bestellungen des Shops, aus seiner API, mit denselben Bausteinen wie die Konsole.',
  },
  {
    id: 'kosten',
    label: 'Kosten',
    icon: 'costs',
    place: 'verwaltung',
    origin: 'core',
    feature: 'costs',
    summary: 'Dieser Monat, Prognose und Budget, je Projekt.',
  },
  {
    id: 'secrets',
    label: 'Secrets',
    icon: 'key',
    place: 'verwaltung',
    origin: 'core',
    feature: 'secrets',
    summary: 'Secrets mit Alter, Rotation und Nutzern. Ansehen und Kopieren nur mit Berechtigung, jeder Zugriff wird protokolliert.',
  },
  {
    id: 'team',
    label: 'Team & Zugriff',
    icon: 'team',
    place: 'verwaltung',
    origin: 'core',
    feature: 'team',
    summary: 'Wer welchen Zugriff hat, Rollen in Worten, Hinweise zu ungenutzten Rechten.',
  },
  // A standard module, switched on: remove the entry and it is gone.
  {
    id: 'ki-modelle',
    label: 'KI-Modelle',
    icon: 'sparkle',
    place: 'verwaltung',
    origin: 'module',
    feature: 'ai-models',
    summary: 'Anbieter, Modelle, Budget und Verbrauch, mit Stufe und Einwilligung.',
  },
];

/** The entries the session's features switch on, in a place, in the order above. */
export function entries(place: Place, features: readonly string[]): NavEntry[] {
  return NAVIGATION.filter((e) => e.place === place && features.includes(e.feature));
}

/** The route of an entry: Chat and Projekte are sections of their own, the rest are entries. */
export function entryRoute(entry: NavEntry): Route {
  if (entry.place === 'verwaltung') return { name: 'admin', page: entry.id };
  if (entry.id === 'chat') return { name: 'chat' };
  if (entry.id === 'projekte') return { name: 'projects' };
  return { name: 'entry', entry: entry.id };
}

export function entryHref(entry: NavEntry): string {
  return href(entryRoute(entry));
}

/** The switched-on entry a route points at, if any. */
export function findEntry(place: Place, id: string | undefined, features: readonly string[]): NavEntry | undefined {
  return NAVIGATION.find((e) => e.place === place && e.id === id && features.includes(e.feature));
}

/** The section a route belongs to, as the navigation marks it: an entry id or `verwaltung`. */
export function sectionOf(route: Route): string {
  switch (route.name) {
    case 'chat':
    case 'offen':
    case 'channel':
      return 'chat';
    case 'projects':
    case 'project':
      return 'projekte';
    case 'admin':
      return 'verwaltung';
    case 'entry':
      return route.entry;
    default:
      return '';
  }
}

const LAST_CHANNEL = 'loopfactory.lastChannel';

/** Remembers the channel the user was in last, for `g c` and the phone's Chat. */
export function rememberChannel(id: string): void {
  try {
    window.sessionStorage.setItem(LAST_CHANNEL, id);
  } catch {
    // Storage blocked: `g c` opens Chat instead.
  }
}

/** The channel the user was in last in this tab, if any. */
export function lastChannel(): string | undefined {
  try {
    return window.sessionStorage.getItem(LAST_CHANNEL) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Where Chat goes: the last channel, else Chat itself. */
export function chatRoute(): Route {
  const channel = lastChannel();
  return channel === undefined ? { name: 'chat' } : { name: 'channel', channel };
}
