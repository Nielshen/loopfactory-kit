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
    expiredTitle: 'Sitzung abgelaufen',
    expiredText: 'Deine Entwürfe bleiben in diesem Tab erhalten und sind nach der Anmeldung wieder da.',
    signIn: 'Neu anmelden',
  },
  build: {
    newer: 'Neue Version · Neu laden',
    line: 'Neue Version',
    reload: 'Neu laden',
  },
  states: {
    loading: (what: string) => `${what} lädt …`,
    retry: 'Erneut versuchen',
    failed: (what: string, plural = false) => `${what} ${plural ? 'konnten' : 'konnte'} nicht geladen werden`,
    requestId: 'Anfrage-ID',
    copy: 'Kopieren',
    copied: 'Kopiert',
    asOf: (time: string) => `Stand ${time}`,
    unreachable: (what: string) => `${what} ist gerade nicht erreichbar`,
    forbiddenTitle: (what: string) => `Kein Zugriff auf ${what}`,
    forbiddenText: 'Deine Rolle umfasst das nicht.',
    forbiddenWho: (who: string) => `Ändern kann das: ${who}.`,
    owner: 'ein Owner deiner Organisation',
    offline: 'Keine Verbindung · versuche es wieder',
    offlineSend: 'Keine Verbindung · die Nachricht bleibt als Entwurf.',
    notice: { maintenance: 'Wartung', incident: 'Störung' },
    notices: 'Hinweise der Plattform',
    status: 'Status ↗',
  },
  notify: {
    title: 'Benachrichtigungen',
    browser: 'Im Browser benachrichtigen',
    hint: 'Neues bei dir, nur solange ein Tab der Konsole offen ist.',
    blocked: 'Im Browser blockiert',
  },
} as const;
