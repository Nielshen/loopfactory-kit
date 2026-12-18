/** Fictitious content of the project tabs: security, docs, architecture, overview. */
import type { ArchNode, DocItem, DocPage, Overview, SecurityReport, Severity } from './contracts';
import { CVE } from './mock-chat';
import { clock, people } from './mock-people';

const PLATFORM = 'plattform';
const APPS = ['mara-b2b', 'shop', 'lager'];

/** Every row knows its projects; the platform sees all of them. */
export function security(projectId: string, now: number): SecurityReport {
  const { ago } = clock(now);
  const { mara, jonas, lea, kai, dev, ops } = people;
  const COUNTS: Record<string, Record<Severity, number>> = {
    'mara-b2b': { critical: 1, high: 1, medium: 3, low: 5 },
    shop: { critical: 1, high: 1, medium: 2, low: 4 },
    lager: { critical: 1, high: 0, medium: 2, low: 2 },
    plattform: { critical: 0, high: 0, medium: 0, low: 0 },
  };
  const all: SecurityReport = {
    counts: { critical: 1, high: 2, medium: 7, low: 11 },
    findings: [
      {
        id: CVE,
        title: `${CVE} · Basis-Image`,
        severity: 'critical',
        projectIds: APPS,
        state: { text: 'Entscheidung offen', tone: 'warn' },
        link: { label: 'In Offen', url: '#/chat', title: 'Wartet auf dich in Offen' },
      },
      {
        id: 'CVE-2026-27450',
        title: 'CVE-2026-27450 · pdfkit',
        severity: 'high',
        projectIds: ['mara-b2b'],
        state: { text: 'Agent behebt', tone: 'agent' },
        live: true,
        link: { label: 'PR #143', url: 'https://git.nordwerk.test/mara-b2b/pulls/143', title: 'Pull Request' },
      },
      {
        id: 'CVE-2026-28114',
        title: 'CVE-2026-28114 · undici',
        severity: 'high',
        projectIds: ['shop'],
        state: { text: 'Agent behebt', tone: 'agent' },
        live: true,
        link: { label: 'PR #142', url: 'https://git.nordwerk.test/shop/pulls/142', title: 'Pull Request' },
      },
    ],
    policies: [{ text: 'worker läuft als root', projectId: 'lager' }],
    sbomAt: ago(21 * 60),
    images: [
      { name: 'portal-web', tag: '4b11f07', signed: true, sbom: true, projectId: 'mara-b2b' },
      { name: 'b2b-api', tag: '4b11f07', signed: true, sbom: true, projectId: 'mara-b2b' },
      { name: 'shop-api', tag: '9e4c2a1', signed: true, sbom: true, projectId: 'shop' },
      { name: 'lager-worker', tag: '5d1e0a2', signed: true, sbom: true, projectId: 'lager' },
      { name: 'konsole', tag: '0.7.0', signed: true, sbom: true, projectId: PLATFORM },
      { name: 'agent-runtime', tag: '1.3.2', signed: true, sbom: true, projectId: PLATFORM },
    ],
    secrets: [
      { name: 'SMTP_PASSWORD', env: 'prod', age: '85 T', rotated: 'läuft ab in 5 T', expiresSoon: true, usedBy: 'b2b-api', projectId: 'mara-b2b' },
      { name: 'DATABASE_URL', env: 'dev', age: '3 T', rotated: 'vor 3 T', expiresSoon: false, usedBy: 'b2b-api, freigabe-worker', projectId: 'mara-b2b' },
      { name: 'PAYMENT_KEY', env: 'prod', age: '12 T', rotated: 'vor 12 T', expiresSoon: false, usedBy: 'shop-api', projectId: 'shop' },
      { name: 'SUPPLIER_TOKEN', env: 'alle', age: '40 T', rotated: 'vor 40 T', expiresSoon: false, usedBy: 'lager-worker', projectId: 'lager' },
      { name: 'CLOUD_API_TOKEN', env: 'prod', age: '20 T', rotated: 'vor 20 T', expiresSoon: false, usedBy: 'cloud-controller', projectId: PLATFORM },
      { name: 'SECRETS_IDENTITY', env: 'alle', age: '6 T', rotated: 'vor 6 T', expiresSoon: false, usedBy: 'external-secrets', projectId: PLATFORM },
    ],
    access: [
      { actor: mara, role: 'Owner', warn: false, projectIds: [PLATFORM, ...APPS] },
      { actor: kai, role: 'Admin · 64 T ungenutzt', warn: true, projectIds: APPS },
      { actor: jonas, role: 'Entwickler', warn: false, projectIds: ['mara-b2b', 'shop'] },
      { actor: lea, role: 'Lesen', warn: false, projectIds: ['mara-b2b', 'shop'] },
      { actor: dev, role: 'Agent · im Auftrag, kein prod', warn: false, projectIds: [PLATFORM, ...APPS] },
      { actor: ops, role: 'Agent · Ausrollen prod', warn: false, projectIds: [PLATFORM, ...APPS] },
    ],
    elevations: [{ text: 'Jonas · Admin prod', left: 'noch 1:40 h', projectId: 'shop' }],
    breakGlass: [{ text: 'Mara · Cluster-Admin prod, 14 min', when: '02.12.', projectId: PLATFORM }],
    audit: [
      { id: 'a1', at: ago(6), actor: ops, text: `Fund ${CVE} gemeldet`, projectIds: APPS },
      { id: 'a2', at: ago(84), actor: jonas, text: 'Admin prod auf Zeit, genehmigt von Mara', projectIds: ['shop'] },
      { id: 'a3', at: ago(300), actor: ops, text: 'Plattform dev ← a91c3f2 · signiert ✓', projectIds: [PLATFORM] },
      { id: 'a4', at: ago(380), actor: ops, text: 'prod ← 4b11f07 · signiert ✓', projectIds: ['mara-b2b'] },
      { id: 'a5', at: ago(21 * 60), actor: ops, text: 'SBOMs für 12 Images erzeugt', projectIds: [PLATFORM, ...APPS] },
      { id: 'a6', at: ago(12 * 24 * 60), actor: mara, text: 'Break-glass Cluster-Admin prod · begründet', projectIds: [PLATFORM] },
    ],
  };
  if (projectId === PLATFORM) return all;
  const mine = (ids: readonly string[]) => ids.includes(projectId);
  return {
    ...all,
    counts: COUNTS[projectId] ?? { critical: 0, high: 0, medium: 0, low: 0 },
    findings: all.findings.filter((f) => mine(f.projectIds)),
    policies: all.policies.filter((p) => p.projectId === projectId),
    images: all.images.filter((i) => i.projectId === projectId),
    secrets: all.secrets.filter((s) => s.projectId === projectId),
    access: all.access.filter((a) => mine(a.projectIds)),
    elevations: all.elevations.filter((e) => e.projectId === projectId),
    breakGlass: all.breakGlass.filter((b) => b.projectId === projectId),
    audit: all.audit.filter((a) => mine(a.projectIds)),
  };
}

export function overview(projectId: string): Overview {
  if (projectId === PLATFORM) {
    return {
      security: { critical: 1, high: 2, headline: 'Basis-Image · wartet auf dich', detail: '2 hoch · Agent behebt' },
      updates: [
        { name: 'Cilium', from: '1.19.3', to: '1.19.4', kind: 'Patch', state: { text: 'dev ✓ · prod Do 06:00', tone: 'agent' } },
        { name: 'Flux', from: '2.7.2', to: '2.7.3', kind: 'Patch', state: { text: 'dev ✓ · prod Do 06:00', tone: 'agent' } },
        { name: 'Kubernetes', from: '1.36.8', to: '1.37.0', kind: 'Minor', state: { text: 'wartet auf dich', tone: 'warn' } },
      ],
    };
  }
  const high = projectId === 'lager' ? 0 : 1;
  return { security: { critical: 1, high, headline: 'Basis-Image · wartet auf dich', detail: high ? '1 hoch · Fix läuft' : 'sonst nichts offen' }, updates: [] };
}

export function doc(projectId: string, version: string, now: number): DocPage | undefined {
  if (projectId !== 'mara-b2b') return undefined;
  const { ago } = clock(now);
  const { jonas, dev } = people;
  return {
    id: 'd-freigabe',
    path: 'docs/bestellfreigabe.md',
    title: 'Bestellfreigabe',
    blocks: [
      {
        kind: 'p',
        runs: [
          { text: 'Großkunden bestellen im Portal auf Rechnung. Bestellungen ' },
          { mark: 'über 5.000 €', commentId: 'c-netto' },
          { text: ' gehen vor dem Versand an die Einkaufsleitung des Kunden.' },
        ],
      },
      {
        kind: 'p',
        runs: [
          { text: 'Die Einkaufsleitung entscheidet ' },
          { mark: 'innerhalb von 24 Stunden', commentId: 'c-weekend' },
          { text: '. Danach erinnert das Portal sie ' },
          { del: 'per E-Mail', changeId: 'c-push' },
          { ins: 'per Push und E-Mail', changeId: 'c-push' },
          { text: '.' },
        ],
      },
      { kind: 'h3', runs: [{ text: 'Abgelehnte Bestellungen' }] },
      { kind: 'p', runs: [{ text: 'Eine abgelehnte Bestellung bleibt 30 Tage als Entwurf im Konto und lässt sich ändern.' }] },
      { kind: 'p', runs: [{ text: `Den Schwellwert legt ADR-0019 fest${version === 'main' ? '' : ` (Fassung ${version})`}.` }] },
    ],
    comments: [
      { id: 'c-netto', kind: 'question', author: dev, at: ago(49), text: 'Netto oder brutto?', meta: '1 Antwort · wartet auf dich', anchor: { channelId: 'mara-b2b', messageId: 'm-netto' } },
      { id: 'c-weekend', kind: 'comment', author: jonas, at: ago(138), text: 'Auch am Wochenende?', meta: '2 Antworten', anchor: { channelId: 'mara-b2b', messageId: 'm-doc1' } },
      { id: 'c-push', kind: 'change', author: dev, at: ago(40), text: '„per E-Mail“ → „per Push und E-Mail“', meta: 'Änderung', anchor: { channelId: 'mara-b2b' } },
    ],
  };
}

export function architecture(projectId: string, version: string): ArchNode[] {
  const branch = version !== 'main';
  if (projectId === PLATFORM) {
    return [
      { name: 'Talos-Knoten', detail: '3 dev · 5 prod', health: 'ok', change: 'same' },
      { name: 'Cilium', detail: branch ? '1.19.4' : '1.19.3', health: 'ok', change: branch ? 'changed' : 'same' },
      { name: 'Flux', detail: '2.7.2', health: 'ok', change: 'same' },
      { name: 'NATS', detail: 'JetStream · 3 Replikas', health: 'ok', change: 'same' },
      { name: 'agent-runtime', detail: '1.3.2 · 6 Pods', health: 'ok', change: 'same' },
    ];
  }
  return [
    { name: 'Browser', detail: 'Einkauf beim Kunden', change: 'same' },
    { name: 'portal-web', detail: '2 Pods · 38 ms', health: 'ok', change: 'same' },
    { name: 'b2b-api', detail: branch ? '+ /rechnungen/monat' : '3 Pods', health: 'ok', change: branch ? 'changed' : 'same' },
    { name: 'postgres', detail: '8 GB · Backup ✓', health: 'ok', change: 'same' },
    { name: 'smtp-relay', detail: 'p95 4 min', health: 'warn', change: 'same' },
    { name: 'freigabe-worker', detail: 'NATS · 0 offen', health: 'ok', change: 'same' },
    ...(branch ? [{ name: 'rechnung-worker', detail: 'neu · Sandbox', change: 'new' as const }] : []),
  ];
}

/** The Docs tab's list: every item with who sees it; "Alle" items are in the repository. */
export function docItems(projectId: string, now: number): DocItem[] {
  const { ago } = clock(now);
  const { mara, jonas, lea, dev, ops } = people;
  const url = `#/projekte/${projectId}/docs`;
  const all = { kind: 'all' } as const;
  const mine = { kind: 'private' } as const;
  if (projectId === PLATFORM) {
    return [
      { id: 'pd-betrieb', kind: 'doc', title: 'Betrieb', path: 'docs/betrieb.md', author: ops, updatedAt: ago(300), visibility: all, url },
      { id: 'pd-adr-0007', kind: 'adr', title: 'ADR-0007 · Talos statt kubeadm', path: 'docs/adr/0007-talos.md', author: jonas, updatedAt: ago(9000), meta: 'angenommen', visibility: all, url },
      { id: 'pd-ueberblick', kind: 'presentation', title: 'Plattform im Überblick', path: 'docs/praesentationen/plattform.md', author: dev, updatedAt: ago(2900), meta: '6 Folien', visibility: all, url },
      { id: 'pd-cilium', kind: 'video', title: 'Cilium-Upgrade · Probelauf', path: 'docs/videos/cilium-upgrade.json', author: ops, updatedAt: ago(95), meta: '2:10', visibility: mine, url },
    ];
  }
  if (projectId !== 'mara-b2b') return [];
  return [
    { id: 'd-freigabe', kind: 'doc', title: 'Bestellfreigabe', path: 'docs/bestellfreigabe.md', author: jonas, updatedAt: ago(40), meta: '3 Kommentare', visibility: all, url },
    { id: 'd-versand', kind: 'doc', title: 'Versand', path: 'docs/versand.md', author: mara, updatedAt: ago(200), meta: 'Entwurf', visibility: { kind: 'people', people: [jonas] }, url },
    { id: 'd-adr-0019', kind: 'adr', title: 'ADR-0019 · Schwellwert der Freigabe', path: 'docs/adr/0019-schwellwert.md', author: dev, updatedAt: ago(52), meta: 'vorgeschlagen', visibility: all, url },
    { id: 'd-adr-0018', kind: 'adr', title: 'ADR-0018 · Rechnung über den Kundenstamm', path: 'docs/adr/0018-kundenstamm.md', author: jonas, updatedAt: ago(7000), meta: 'angenommen', visibility: all, url },
    {
      id: 'd-rfc-0003',
      kind: 'rfc',
      title: 'RFC-0003 · Sammelrechnung',
      path: 'docs/rfc/0003-sammelrechnung.md',
      author: jonas,
      updatedAt: ago(180),
      visibility: { kind: 'people', people: [mara, lea] },
      share: { number: 142, url: 'https://git.loop.test/mara-b2b/pulls/142', state: 'open', path: 'docs/rfc/0003-sammelrechnung.md' },
      url,
    },
    { id: 'd-grosskunden', kind: 'presentation', title: 'Für Großkunden', path: 'docs/praesentationen/grosskunden.md', author: dev, updatedAt: ago(75), meta: '8 Folien', visibility: mine, url },
    { id: 'd-adr-ab', kind: 'presentation', title: 'ADR-0019 A gegen B', path: 'docs/praesentationen/adr-0019.md', author: jonas, updatedAt: ago(130), meta: '4 Folien', visibility: { kind: 'people', people: [mara] }, url },
    { id: 'd-flow', kind: 'video', title: 'Freigabe-Flow', path: 'docs/videos/freigabe-flow.json', author: dev, updatedAt: ago(30), meta: '0:48', visibility: mine, url },
  ];
}
