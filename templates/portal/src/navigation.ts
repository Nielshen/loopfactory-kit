/**
 * What the top navigation and the gear "Verwaltung" hold. The core is fixed;
 * modules and extensions appear when they are switched on here and disappear
 * when they are taken out. Nothing is labelled "module" in the console.
 */
import type { IconName } from '@/components/icons';
import type { Capability } from '@/lib/roles';
import { to } from '@/router';

export type Place = 'top' | 'verwaltung';

export interface NavEntry {
  /** The route segment: `#/<id>` on top, `#/verwaltung/<id>` behind the gear. */
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly place: Place;
  /** Core is always there; a module or an extension is switched on in this file. */
  readonly origin: 'core' | 'module' | 'extension';
  /** One line: the tooltip and the empty state's text. */
  readonly summary: string;
  /** Hidden unless the session has it; the server checks again. */
  readonly requires?: Capability;
  /** For an extension: the app that brings it. */
  readonly app?: string;
}

export const NAVIGATION: readonly NavEntry[] = [
  { id: 'chat', label: 'Chat', icon: 'chat', place: 'top', origin: 'core', summary: 'Offen und alle Kanäle' },
  { id: 'projekte', label: 'Projekte', icon: 'apps', place: 'top', origin: 'core', summary: 'Plattform und Apps' },
  // A standard module: customer files in object storage (`@loopfactory/files`).
  {
    id: 'dateien',
    label: 'Dateien',
    icon: 'file',
    place: 'top',
    origin: 'module',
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
    summary: 'Die Bestellungen des Shops, aus seiner API, mit denselben Bausteinen wie die Konsole.',
  },
  {
    id: 'kosten',
    label: 'Kosten',
    icon: 'costs',
    place: 'verwaltung',
    origin: 'core',
    requires: 'costs.view',
    summary: 'Dieser Monat, Prognose und Budget, je Projekt.',
  },
  {
    id: 'secrets',
    label: 'Secrets',
    icon: 'key',
    place: 'verwaltung',
    origin: 'core',
    requires: 'secrets.view',
    summary: 'Secrets mit Alter, Rotation und Nutzern. Ansehen und Kopieren nur mit Berechtigung, jeder Zugriff wird protokolliert.',
  },
  {
    id: 'team',
    label: 'Team & Zugriff',
    icon: 'team',
    place: 'verwaltung',
    origin: 'core',
    requires: 'team.view',
    summary: 'Wer welchen Zugriff hat, Rollen in Worten, Hinweise zu ungenutzten Rechten.',
  },
  // A standard module, switched on: remove the entry and it is gone.
  {
    id: 'ki-modelle',
    label: 'KI-Modelle',
    icon: 'sparkle',
    place: 'verwaltung',
    origin: 'module',
    requires: 'modules.manage',
    summary: 'Anbieter, Modelle, Budget und Verbrauch, mit Stufe und Einwilligung.',
  },
];

/** The entries a session may see, in a place, in the order above. */
export function entries(place: Place, allowed: (capability: Capability) => boolean): NavEntry[] {
  return NAVIGATION.filter((e) => e.place === place && (e.requires === undefined || allowed(e.requires)));
}

export function entryHref(entry: NavEntry): string {
  return to(entry.place === 'top' ? entry.id : `verwaltung/${entry.id}`);
}

/** The entry a route points at, if any. */
export function findEntry(place: Place, id: string | undefined): NavEntry | undefined {
  return NAVIGATION.find((e) => e.place === place && e.id === id);
}
