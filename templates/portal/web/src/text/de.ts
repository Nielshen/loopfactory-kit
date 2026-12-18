/**
 * The German text catalogue. One sentence per error code: the code decides
 * the wording, never the server's `message`. A second language is a second
 * file of the same shape.
 */
export const de = {
  errors: {
    unauthenticated: 'Sitzung abgelaufen · bitte neu anmelden.',
    forbidden: 'Dafür fehlt dir die Berechtigung.',
    'not-found': 'Das gibt es nicht oder nicht mehr.',
    invalid: 'Die Eingabe passt nicht · bitte prüfen.',
    conflict: 'Das hat sich inzwischen geändert · bitte neu laden.',
    'rate-limited': 'Zu viele Anfragen · bitte kurz warten.',
    timeout: 'Das dauert zu lange · bitte erneut versuchen.',
    unavailable: 'Gerade nicht erreichbar · bitte später erneut versuchen.',
    internal: 'Etwas ist schiefgegangen · bitte erneut versuchen.',
    gone: 'Diese Konsole ist zu alt · bitte aktualisieren.',
    network: 'Keine Verbindung · versuche es wieder.',
    malformed: 'Die Antwort war unlesbar · bitte neu laden.',
    aborted: 'Abgebrochen.',
  },
  session: {
    expired: 'Sitzung abgelaufen · Neu anmelden',
  },
  build: {
    newer: 'Neue Version · Neu laden',
  },
} as const;
