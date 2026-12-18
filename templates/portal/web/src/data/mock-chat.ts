/**
 * Fictitious chat data: open items, channels and messages. Every person,
 * company and domain is made up; domains use the reserved `.test` TLD.
 */
import type { BallItem, Channel, Draft, Message } from './contracts';
import { clock, people } from './mock-people';

const GIT = 'https://git.nordwerk.test';
const doc = (label: string, project = 'mara-b2b') => ({ label, url: `#/projekte/${project}/docs`, title: 'Zur Stelle im Doc' });

export const CVE = 'CVE-2026-31337';

/** Items whose message is answered with them; the mock keeps both in step. */
export function ballItems(now: number): BallItem[] {
  const { ago } = clock(now);
  const { mara, jonas, lea, dev, ops, review, renovate } = people;
  return [
    {
      id: 'i-cve',
      projectIds: ['mara-b2b', 'shop', 'lager'],
      title: `${CVE} · kritisch · Basis-Image`,
      tag: { text: 'Sicherheit', tone: 'bad' },
      from: ops,
      holder: mara,
      at: ago(8),
      meta: 'Basis-Image heute aktualisieren? Debian 12 → 13, nicht automatisch',
      choices: [
        { id: 'a', label: 'A · heute', recommended: true, title: 'Empfehlung · heute 18:00, je App ca. 1 min Neustart' },
        { id: 'b', label: 'B · Do', title: 'Im Wartungsfenster Do 06:00' },
      ],
      actions: [],
      anchor: { channelId: 'mara-b2b', messageId: 'm-cve-mara-b2b' },
      link: { label: 'Details', url: '#/projekte/plattform/sicherheit', title: 'Plattform › Sicherheit' },
    },
    {
      id: 'i-k8s',
      projectIds: ['plattform'],
      title: 'Kubernetes 1.36.8 → 1.37.0',
      tag: { text: 'Update', tone: 'warn' },
      from: ops,
      holder: mara,
      at: ago(110),
      meta: 'Plattform · Wartungsfenster nötig',
      actions: ['done'],
      doneTitle: 'Do 06:00 freigeben',
      anchor: { channelId: 'plattform', messageId: 'm-k8s' },
    },
    {
      id: 'i-adr',
      projectIds: ['mara-b2b'],
      title: 'ADR-0019 · Freigabe großer Bestellungen',
      tag: { text: 'Entscheidung', tone: 'warn' },
      from: dev,
      holder: mara,
      at: ago(75),
      meta: 'Mara B2B · Empfehlung B',
      choices: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B', recommended: true, title: 'Empfehlung' },
      ],
      actions: [],
      anchor: { channelId: 'mara-b2b', messageId: 'm-adr' },
    },
    {
      id: 'i-netto',
      projectIds: ['mara-b2b'],
      title: 'Netto oder brutto?',
      tag: { text: 'Frage', tone: 'agent' },
      from: dev,
      holder: mara,
      at: ago(49),
      meta: 'Mara B2B · „über 5.000 €“',
      choices: [
        { id: 'netto', label: 'Netto', recommended: true },
        { id: 'brutto', label: 'Brutto' },
      ],
      actions: [],
      anchor: { channelId: 'mara-b2b', messageId: 'm-netto' },
      link: doc('Doc'),
    },
    {
      id: 'i-review',
      projectIds: ['mara-b2b'],
      title: 'PR #141 · Sammelrechnung monatlich',
      tag: { text: 'Review', tone: 'info' },
      from: review,
      holder: mara,
      at: ago(36),
      meta: 'Mara B2B · review-agent: 1 Anmerkung offen',
      actions: ['done'],
      doneTitle: 'Freigeben',
      anchor: { channelId: 'mara-b2b', messageId: 'm-review' },
    },
    {
      id: 'i-jonas',
      projectIds: ['mara-b2b'],
      title: 'Budget pro Konto bei Rahmenverträgen?',
      tag: { text: 'Erwähnt', tone: 'neutral' },
      from: jonas,
      holder: mara,
      at: ago(8),
      meta: 'Mara B2B · Jonas fragt dich',
      actions: ['draft'],
      anchor: { channelId: 'mara-b2b', messageId: 'm-jonas' },
    },
    {
      id: 'i-checkout',
      projectIds: ['shop'],
      title: 'Checkout p95 900 ms',
      tag: { text: 'Alarm', tone: 'bad' },
      from: ops,
      holder: mara,
      at: ago(18),
      meta: 'Shop · prod · seit 15:02',
      actions: ['issue', 'ignore'],
      anchor: { channelId: 'shop', messageId: 'm-checkout' },
    },
    // Bei anderen: someone else has the ball.
    other('o-pdfkit', ['mara-b2b'], 'CVE-2026-27450 · hoch · pdfkit', dev, 'behebt · PR #143', true, ago(30)),
    other('o-undici', ['shop'], 'CVE-2026-28114 · hoch · undici', ops, 'behebt · PR #142', true, ago(40)),
    other('o-adr18', ['mara-b2b'], 'ADR-0018 · Rollen im Kundenkonto', jonas, 'Review', false, ago(160)),
    other('o-import', ['mara-b2b'], 'Preislisten-Import', dev, 'baut', true, ago(5)),
    other('o-versand', ['mara-b2b'], 'versand.md · „Teillieferungen“', lea, 'Kommentar', false, ago(200)),
    other('o-cilium', ['plattform'], 'Cilium 1.19.3 → 1.19.4', renovate, 'prod Do 06:00', false, ago(260)),
    other('o-worker', ['plattform'], 'worker-2 · Speicher 86 %', ops, 'beobachtet', true, ago(70)),
    other('o-backup', ['lager'], 'Backup-Test', ops, 'läuft', true, ago(12)),
  ];

  function other(
    id: string,
    projectIds: string[],
    title: string,
    holder: BallItem['holder'],
    doing: string,
    live: boolean,
    at: string,
  ): BallItem {
    return { id, projectIds, title, tag: { text: 'Aufgabe', tone: 'neutral' }, from: holder, holder, doing, live, at, meta: '', actions: [] };
  }
}

export function channels(): Channel[] {
  const { mara, jonas, lea, dev, ops, review } = people;
  const team = [mara, jonas, lea, dev, ops, review];
  const project = (id: string, projectId = id): Channel => ({ id, kind: 'project', name: id, projectId, members: team });
  const direct = (peer: Channel['members'][number]): Channel => ({ id: `dm-${peer.id}`, kind: 'direct', name: peer.name, peer, members: [mara, peer] });
  return [
    project('plattform'),
    project('mara-b2b'),
    project('shop'),
    project('lager'),
    { id: 'allgemein', kind: 'general', name: 'allgemein', members: team },
    { id: 'releases', kind: 'general', name: 'releases', members: team },
    direct(jonas),
    direct(lea),
    direct(dev),
    direct(ops),
    direct(review),
  ];
}

export const JONAS_DRAFT = 'Ja, auch bei Rahmenverträgen: Das Budget gilt pro Kundenkonto, der Vertrag legt die Höhe fest (§4).';

export function drafts(): Record<string, Draft> {
  return {
    'mara-b2b': {
      by: people.dev,
      to: people.jonas,
      text: JONAS_DRAFT,
      sources: [
        { kind: 'doc', label: 'Rahmenvertrag §4', url: '#/projekte/mara-b2b/docs' },
        { kind: 'doc', label: 'ADR-0019', url: '#/projekte/mara-b2b/docs' },
      ],
    },
  };
}

const security = (id: string, channelId: string, also: string[], at: string): Message => ({
  id,
  channelId,
  author: people.ops,
  at,
  context: 'Sicherheit',
  kind: 'security',
  severity: 'bad',
  title: 'Basis-Image · kritisch',
  finding: CVE,
  also,
  state: { text: 'Entscheidung offen', tone: 'warn' },
  link: { label: `Teil von ${CVE}`, url: '#/chat', title: 'Ein Eintrag in Offen für alle betroffenen Projekte' },
});

export function messages(now: number): Message[] {
  const { ago } = clock(now);
  const { mara, jonas, lea, dev, ops, review, renovate } = people;
  const prod = (project: string) => ({ label: 'prod', url: `#/projekte/${project}`, title: 'Umgebungen im Überblick' });
  return [
    // # plattform
    { id: 'p1', channelId: 'plattform', author: ops, at: ago(300), kind: 'event', title: 'dev', sha: '← a91c3f2', text: 'Cilium 1.19.4 · Flux 2.7.3', tags: [{ text: '✓ gesund', tone: 'ok' }] },
    {
      id: 'p2',
      channelId: 'plattform',
      author: renovate,
      at: ago(260),
      kind: 'event',
      title: 'Cilium 1.19.3 → 1.19.4',
      text: 'dev ✓ · prod Do 06:00',
      tags: [{ text: 'Patch', tone: 'neutral' }],
      link: { label: 'PR #57', url: `${GIT}/plattform/pulls/57`, title: 'Pull Request' },
    },
    {
      id: 'm-k8s',
      channelId: 'plattform',
      author: ops,
      at: ago(110),
      context: 'Update',
      kind: 'text',
      text: 'Kubernetes 1.36.8 → 1.37.0 ist auf dev getestet, 2 Deprecations behoben. prod braucht ein Wartungsfenster: Do 06:00?',
      sources: [{ kind: 'code', label: 'PR #58', url: `${GIT}/plattform/pulls/58` }],
    },
    {
      id: 'm-node',
      channelId: 'plattform',
      author: ops,
      at: ago(70),
      context: 'Monitoring',
      kind: 'alert',
      severity: 'warn',
      title: 'worker-2 · Speicher 86 %',
      env: 'prod',
      detail: 'Speicher steigt seit 13:10 · ops-agent beobachtet',
      series: [0.5, 0.55, 0.6, 0.62, 0.7, 0.8, 0.86],
      link: { label: 'Monitoring', url: '#/projekte/plattform/monitoring', title: 'Plattform › Monitoring' },
    },
    // # mara-b2b
    { id: 'm1', channelId: 'mara-b2b', author: ops, at: ago(380), kind: 'event', title: 'Release v1.8 auf prod', sha: '4b11f07', tags: [{ text: '✓ gesund', tone: 'ok' }], link: prod('mara-b2b') },
    { id: 'm2', channelId: 'mara-b2b', author: ops, at: ago(230), kind: 'event', title: 'dev', sha: '← 7c2e9aa', text: 'Versandlabel als PDF', tags: [{ text: '✓ 42/42', tone: 'ok' }] },
    {
      id: 'm-digest',
      channelId: 'mara-b2b',
      author: ops,
      at: ago(400),
      kind: 'event',
      title: 'Sicherheit · Wochenbericht',
      tags: [
        { text: '3 mittel', tone: 'warn' },
        { text: '5 niedrig', tone: 'neutral' },
        { text: '✓ 2 behoben', tone: 'ok' },
      ],
      link: { label: 'Bericht', url: '#/projekte/mara-b2b/sicherheit', title: 'Mara B2B › Sicherheit' },
    },
    {
      id: 'm-doc1',
      channelId: 'mara-b2b',
      author: jonas,
      at: ago(138),
      context: 'Kommentar im Doc',
      kind: 'comment',
      on: 'doc',
      quote: 'Die Einkaufsleitung entscheidet innerhalb von 24 Stunden.',
      highlight: 'innerhalb von 24 Stunden',
      text: 'Auch am Wochenende?',
      link: doc('bestellfreigabe.md'),
      thread: {
        replies: [
          { id: 'm-doc1-r1', author: dev, at: ago(136), text: 'Vorschlag: an Werktagen. Soll ich das ergänzen?' },
          { id: 'm-doc1-r2', author: lea, at: ago(131), text: 'Werktage reichen.' },
        ],
      },
    },
    {
      id: 'm-pr139',
      channelId: 'mara-b2b',
      author: dev,
      at: ago(110),
      context: 'Kommentar in PR #139',
      kind: 'comment',
      on: 'pr',
      quote: 'versand.ts:88 · if (rest > 0) teillieferung(rest)',
      text: 'Teillieferung ohne eigene Rechnung?',
      link: { label: 'PR #139', url: `${GIT}/mara-b2b/pulls/139`, title: 'Pull Request' },
    },
    {
      id: 'm-adr',
      channelId: 'mara-b2b',
      author: dev,
      at: ago(75),
      kind: 'adr',
      number: 'ADR-0019',
      title: 'Freigabe großer Bestellungen',
      options: [
        { id: 'a', label: 'A · Fester Schwellwert', detail: 'ab 5.000 € netto' },
        { id: 'b', label: 'B · Budget pro Konto', detail: 'Monatsbudget je Kunde', recommended: true },
      ],
      link: doc('Doc'),
      thread: { replies: [{ id: 'm-adr-r1', author: jonas, at: ago(68), text: 'B passt besser zu Rahmenverträgen.' }] },
    },
    {
      id: 'm-transcript',
      channelId: 'mara-b2b',
      author: dev,
      at: ago(58),
      kind: 'transcript',
      title: 'Anruf · Transkript',
      meta: '12 min · Jonas, Lea, du',
      suggestions: [
        {
          id: 's-schwelle',
          text: 'Schwellwert pro Kundenkonto statt global',
          action: '→ ADR-Entwurf',
          target: { channelId: 'mara-b2b', messageId: 'm-adr', label: 'ADR-0019' },
        },
      ],
      link: { label: 'Lesen', url: '#/projekte/mara-b2b/docs', title: 'Transkript lesen' },
    },
    {
      id: 'm-netto',
      channelId: 'mara-b2b',
      author: dev,
      at: ago(49),
      context: 'Frage im Doc',
      kind: 'comment',
      on: 'doc',
      quote: 'Bestellungen über 5.000 € gehen vor dem Versand an die Einkaufsleitung.',
      highlight: 'über 5.000 €',
      text: 'Netto oder brutto? Die Preislisten rechnen netto.',
      link: doc('bestellfreigabe.md'),
      choices: [
        { id: 'netto', label: 'Netto', recommended: true },
        { id: 'brutto', label: 'Brutto' },
      ],
      thread: { replies: [{ id: 'm-netto-r1', author: lea, at: ago(47), text: 'Netto, denke ich. @Mara?' }] },
    },
    {
      id: 'm-review',
      channelId: 'mara-b2b',
      author: review,
      at: ago(36),
      kind: 'review',
      title: 'Review von review-agent · PR #141 · 4 Anmerkungen',
      summary: '1 und 2 behoben · 4 verworfen (Lea: mit Kunde abgestimmt) · offen: 3, Zeitzone im Cron.',
      comments: [
        {
          id: 'r1',
          location: 'rechnung.ts:41',
          code: 'summe += pos.preis * pos.menge',
          text: 'Float-Summe. Besser in Cent rechnen.',
          state: 'fixed',
          replies: [{ id: 'r1-1', author: dev, at: ago(30), text: 'Behoben in 3f2a9c1.' }],
        },
        {
          id: 'r2',
          location: 'schema.ts:12',
          code: 'invoice_day: smallint',
          text: 'Kein Check auf 1–28.',
          state: 'fixed',
          replies: [
            { id: 'r2-1', author: jonas, at: ago(22), text: 'Warum nicht fest der Monatserste?' },
            { id: 'r2-2', author: review, at: ago(20), text: 'Zwei Großkunden rechnen zum 15. ab. Check ist drin.' },
          ],
        },
        { id: 'r3', location: 'cron.ts:7', code: "schedule('0 0 15 * *')", text: 'Läuft in UTC, nicht Europe/Berlin.', state: 'open', replies: [] },
        {
          id: 'r4',
          location: 'pdf.ts:120',
          code: 'fontSize: 7',
          text: 'Schrift unter 8 pt.',
          state: 'dropped',
          replies: [{ id: 'r4-1', author: lea, at: ago(17), text: 'Fußzeile, mit Kunde abgestimmt. Bleibt.' }],
        },
      ],
      thread: { replies: [], session: { members: [review, dev, jonas, lea, mara], live: true } },
    },
    {
      id: 'm-mail',
      channelId: 'mara-b2b',
      author: ops,
      at: ago(28),
      context: 'Monitoring',
      kind: 'alert',
      severity: 'warn',
      title: 'Freigabe-Mails verzögert · p95 4 min',
      env: 'prod',
      detail: 'smtp-relay · 3 von 40 Mails über 5 min · seit 14:41',
      series: [0.15, 0.18, 0.14, 0.2, 0.55, 0.8, 0.95],
      link: { label: 'Monitoring', url: '#/projekte/mara-b2b/monitoring', title: 'Mara B2B › Monitoring' },
    },
    { id: 'm-lea', channelId: 'mara-b2b', author: lea, at: ago(12), kind: 'text', text: 'Wo ist das Limit für Freigaben definiert?' },
    {
      id: 'm-fact',
      channelId: 'mara-b2b',
      author: dev,
      at: ago(12),
      context: 'aus Repo und Docs',
      kind: 'text',
      text: 'In config/freigabe.ts, Zeile 14: LIMIT_NETTO = 5000. Die Regel dazu steht in bestellfreigabe.md.',
      sources: [
        { kind: 'code', label: 'config/freigabe.ts:14', url: `${GIT}/mara-b2b/src/branch/main/config/freigabe.ts#L14` },
        { kind: 'doc', label: 'bestellfreigabe.md', url: '#/projekte/mara-b2b/docs' },
      ],
      correctable: true,
    },
    { id: 'm-jonas', channelId: 'mara-b2b', author: jonas, at: ago(8), kind: 'text', text: '@Mara gilt das Budget pro Konto auch bei Rahmenverträgen?' },
    security('m-cve-mara-b2b', 'mara-b2b', ['Shop', 'Lager'], ago(6)),
    // # shop
    { id: 's1', channelId: 'shop', author: ops, at: ago(330), kind: 'event', title: 'prod', sha: '← 9e4c2a1', text: 'Gutschein im Warenkorb', tags: [{ text: '✓', tone: 'ok' }], link: prod('shop') },
    { id: 's2', channelId: 'shop', author: lea, at: ago(310), kind: 'text', text: 'Gutschein-Banner ist live.' },
    {
      id: 'm-checkout',
      channelId: 'shop',
      author: ops,
      at: ago(18),
      context: 'Monitoring',
      kind: 'alert',
      severity: 'bad',
      title: 'Checkout p95 900 ms',
      env: 'prod',
      detail: 'shop-api · seit 15:02 · Zahlungsdienst antwortet langsam',
      series: [0.2, 0.22, 0.2, 0.3, 0.7, 0.9, 0.92],
      link: { label: 'Monitoring', url: '#/projekte/shop/monitoring', title: 'Shop › Monitoring' },
    },
    security('m-cve-shop', 'shop', ['Mara B2B', 'Lager'], ago(6)),
    // # lager
    { id: 'l1', channelId: 'lager', author: ops, at: ago(720), kind: 'event', title: 'Backup ✓', text: 'Wiederherstellung getestet' },
    { id: 'l2', channelId: 'lager', author: dev, at: ago(420), kind: 'text', text: 'Inventur-Export ist fertig und läuft in der Sandbox.' },
    security('m-cve-lager', 'lager', ['Mara B2B', 'Shop'], ago(6)),
    // general channels
    { id: 'g1', channelId: 'allgemein', author: jonas, at: ago(2900), kind: 'text', text: 'Freitag Demo um 15 Uhr.' },
    { id: 'g2', channelId: 'allgemein', author: lea, at: ago(2880), kind: 'text', text: 'Bin dabei.' },
    { id: 'g3', channelId: 'releases', author: ops, at: ago(380), kind: 'text', text: 'Mara B2B v1.8 auf prod.' },
    { id: 'g4', channelId: 'releases', author: ops, at: ago(330), kind: 'text', text: 'Shop v2.15 auf prod.' },
    // direct chats
    { id: 'd1', channelId: 'dm-jonas', author: jonas, at: ago(160), kind: 'text', text: 'Hast du kurz Zeit für ADR-0018?' },
    { id: 'd2', channelId: 'dm-lea', author: lea, at: ago(250), kind: 'text', text: 'Teillieferungen schaue ich morgen an.' },
    { id: 'd3', channelId: 'dm-dev-agent', author: dev, at: ago(35), kind: 'text', text: 'Drei Aufgaben offen, alle in #mara-b2b.' },
    { id: 'd4', channelId: 'dm-ops-agent', author: ops, at: ago(5), kind: 'text', text: 'Checkout langsam, Alarm in #shop.' },
    { id: 'd5', channelId: 'dm-review-agent', author: review, at: ago(36), kind: 'text', text: 'Review zu PR #141 steht im Thread in #mara-b2b.' },
    { id: 'd6', channelId: 'dm-jonas', author: mara, at: ago(150), kind: 'text', text: 'Nach 16 Uhr, passt das?' },
  ];
}
