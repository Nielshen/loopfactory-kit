/** Fictitious content of the project tabs: security, docs, architecture, gallery, overview. */
import type { ArchNode, DocPage, GalleryItem, Overview, SecurityReport, Severity } from './contracts';
import { CVE } from './mock-chat';
import { clock, people } from './mock-people';

const PLATFORM = 'plattform';
const APPS = ['mara-b2b', 'shop', 'lager'];

/** Every row knows its projects; the platform sees all of them. */
export function security(projectId: string, now: number): SecurityReport {
  const { ago } = clock(now);
  const { mara, jonas, lea, dev, ops } = people;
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
      { actor: mara, role: 'Inhaberin', warn: false, projectIds: [PLATFORM, ...APPS] },
      { actor: jonas, role: 'Admin prod · 74 T ungenutzt', warn: true, projectIds: ['mara-b2b', 'shop'] },
      { actor: lea, role: 'Schreiben', warn: false, projectIds: ['mara-b2b', 'shop'] },
      { actor: dev, role: 'Schreiben, kein prod', warn: false, projectIds: [PLATFORM, ...APPS] },
      { actor: ops, role: 'Ausrollen prod', warn: false, projectIds: [PLATFORM, ...APPS] },
    ],
    elevations: [{ text: 'Lea · Admin prod', left: 'noch 1:40 h', projectId: 'shop' }],
    breakGlass: [{ text: 'Mara · Cluster-Admin prod, 14 min', when: '02.12.', projectId: PLATFORM }],
    audit: [
      { id: 'a1', at: ago(6), actor: ops, text: `Fund ${CVE} gemeldet`, projectIds: APPS },
      { id: 'a2', at: ago(84), actor: lea, text: 'Admin prod auf Zeit, genehmigt von Mara', projectIds: ['shop'] },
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
    path: 'docs/bestellfreigabe.md',
    title: 'Bestellfreigabe',
    files: ['bestellfreigabe.md', 'versand.md', 'ADR-0019', 'ADR-0018'],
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

export function gallery(projectId: string): GalleryItem[] {
  if (projectId === PLATFORM) {
    return [
      { id: 'g-p1', kind: 'presentation', title: 'Plattform im Überblick', tags: [{ text: 'Präsentation · 6', tone: 'neutral' }], url: '#' },
      { id: 'g-p2', kind: 'image', title: 'Grafana · Knoten', tags: [{ text: 'Screenshot', tone: 'neutral' }], url: '#' },
    ];
  }
  return [
    { id: 'g1', kind: 'presentation', title: 'Für Großkunden', tags: [{ text: 'Präsentation · 8', tone: 'neutral' }, { text: 'Agent', tone: 'agent' }], url: '#' },
    { id: 'g2', kind: 'presentation', title: 'ADR-0019 A gegen B', tags: [{ text: 'Präsentation · 4', tone: 'neutral' }, { text: 'Jonas', tone: 'neutral' }], url: '#' },
    { id: 'g3', kind: 'video', title: 'Freigabe-Flow · 0:48', tags: [{ text: 'neu', tone: 'ok' }, { text: 'Video · Agent', tone: 'agent' }], url: '#' },
    { id: 'g4', kind: 'image', title: 'Sammelrechnung.pdf', tags: [{ text: 'PR #141', tone: 'info' }, { text: 'Screenshot', tone: 'neutral' }], url: '#' },
  ];
}
