/** Fictitious projects: the platform first, then the apps. Domains use the reserved `.test` TLD. */
import type { Environment, Metric, Project, Version } from './contracts';
import { clock, people } from './mock-people';

const metrics = (p95: string, orders: string): Metric[] => [
  { label: 'p95', title: 'Antwortzeit p95', value: p95, series: [0.5, 0.6, 0.45, 0.7, 0.55, 0.5, 0.6] },
  { label: 'Fehler', title: 'Fehlerquote', value: '0,1 %', series: [0.2, 0.15, 0.25, 0.15, 0.18, 0.2, 0.15] },
  { label: 'Bestellungen', title: 'Bestellungen heute', value: orders, series: [0.4, 0.65, 0.8, 0.6, 0.9, 0.7, 0.75] },
];

export function projects(now: number): Project[] {
  const { ago, inMinutes } = clock(now);
  const { dev, ops, lea } = people;
  const stage = (e: Environment) => e;
  const devAndProd = (id: string, devSha: string, prodTag: string, behind: number, prodHealth: Environment['health']) => [
    stage({
      id: `${id}-dev`,
      kind: 'dev',
      health: 'ok',
      url: `https://dev.${id}.loop.test`,
      commit: { sha: devSha, dirty: false },
      title: 'Letzter Stand von main',
      ref: 'main',
      deployedAt: ago(90),
      deployedBy: ops,
      behindDev: 0,
    }),
    stage({
      id: `${id}-prod`,
      kind: 'prod',
      health: prodHealth,
      url: `https://${id}.nordwerk.test`,
      commit: { sha: `${devSha.slice(0, 3)}0f1e`, dirty: false },
      title: `${prodTag} · Stand der letzten Freigabe`,
      ref: prodTag,
      deployedAt: ago(3 * 24 * 60),
      deployedBy: ops,
      behindDev: behind,
    }),
  ];

  return [
    {
      id: 'plattform',
      kind: 'platform',
      name: 'Loopfactory-Plattform',
      health: 'ok',
      healthText: 'Gesund',
      channelId: 'plattform',
      links: [{ label: 'Status', url: 'https://status.loop.test', title: 'Statusseite der Plattform' }],
      // Listed prod first on purpose: screens order environments themselves.
      environments: [
        {
          id: 'cluster-prod',
          kind: 'prod',
          health: 'ok',
          url: 'https://flux.loop.test/prod',
          commit: { sha: '7d04b1e', dirty: false },
          title: 'Cluster prod',
          ref: 'main',
          deployedAt: ago(380),
          deployedBy: ops,
          behindDev: 2,
          facts: [
            { label: 'Knoten', value: '5' },
            { label: 'Talos', value: '1.14.8' },
            { label: 'Kubernetes', value: '1.36.8' },
          ],
        },
        {
          id: 'cluster-dev',
          kind: 'dev',
          health: 'ok',
          url: 'https://flux.loop.test/dev',
          commit: { sha: 'a91c3f2', dirty: false },
          title: 'Cluster dev',
          ref: 'main',
          deployedAt: ago(300),
          deployedBy: ops,
          behindDev: 0,
          facts: [
            { label: 'Knoten', value: '3' },
            { label: 'Talos', value: '1.14.8' },
            { label: 'Kubernetes', value: '1.36.8' },
          ],
        },
      ],
      metrics: [
        { label: 'CPU', title: 'CPU aller Knoten', value: '41 %', series: [0.4, 0.45, 0.38, 0.42, 0.41, 0.44, 0.41] },
        { label: 'Speicher', title: 'Speicher aller Knoten', value: '63 %', series: [0.55, 0.56, 0.58, 0.6, 0.61, 0.62, 0.63] },
        { label: 'Pods', title: 'Laufende Pods', value: '148', series: [0.7, 0.7, 0.72, 0.71, 0.74, 0.73, 0.74] },
      ],
    },
    {
      id: 'mara-b2b',
      kind: 'app',
      name: 'Mara B2B',
      health: 'ok',
      healthText: 'Gesund · alle Checks grün',
      channelId: 'mara-b2b',
      links: [{ label: 'Portal', url: 'https://b2b.nordwerk.test', title: 'Bestellportal für Großkunden' }],
      // Listed out of order on purpose: screens order environments themselves.
      environments: [
        {
          id: 'mara-prod',
          kind: 'prod',
          health: 'ok',
          url: 'https://b2b.nordwerk.test',
          commit: { sha: '4b11f07', dirty: false },
          title: 'v1.8 · Freigabe-Mail',
          ref: 'v1.8',
          deployedAt: ago(380),
          deployedBy: ops,
          behindDev: 3,
        },
        {
          id: 'mara-dev',
          kind: 'dev',
          health: 'ok',
          url: 'https://dev.mara-b2b.loop.test',
          commit: { sha: '7c2e9aa', dirty: false },
          title: 'Versandlabel als PDF',
          ref: 'main',
          deployedAt: ago(230),
          deployedBy: ops,
          behindDev: 0,
        },
        {
          id: 'mara-pr-141',
          kind: 'sandbox',
          health: 'ok',
          url: 'https://pr-141.mara-b2b.loop.test',
          commit: { sha: 'b7d01e3', dirty: false },
          title: 'Sammelrechnung monatlich',
          ref: 'feat/sammelrechnung',
          deployedAt: ago(12),
          deployedBy: dev,
          expiresAt: inMinutes(300),
          behindDev: 1,
        },
        {
          id: 'mara-lk-teil',
          kind: 'sandbox',
          health: 'warn',
          url: 'https://lk-teil.mara-b2b.loop.test',
          commit: { sha: 'e81b0d4', dirty: true },
          title: 'Teillieferungen',
          ref: 'fix/teillieferung',
          deployedAt: ago(3),
          deployedBy: lea,
          expiresAt: inMinutes(45),
          behindDev: 0,
        },
      ],
      metrics: metrics('240 ms', '58'),
    },
    {
      id: 'shop',
      kind: 'app',
      name: 'Shop',
      health: 'bad',
      healthText: 'Checkout langsam',
      channelId: 'shop',
      links: [{ label: 'Website', url: 'https://shop.nordwerk.test', title: 'Öffentliche Website des Shops' }],
      environments: devAndProd('shop', '9e4c2a1', 'v2.15', 0, 'bad'),
      metrics: metrics('900 ms', '132'),
    },
    {
      id: 'lager',
      kind: 'app',
      name: 'Lager',
      health: 'ok',
      healthText: 'Gesund',
      channelId: 'lager',
      links: [{ label: 'Portal', url: 'https://lieferanten.nordwerk.test', title: 'Lieferantenportal' }],
      environments: devAndProd('lager', '5d1e0a2', 'v0.9', 1, 'ok'),
      metrics: metrics('180 ms', '–'),
    },
  ];
}

export function versions(projectId: string): Version[] {
  const { dev, jonas, lea, mara, renovate, platform } = people;
  const main: Version = { name: 'main', protected: true, ahead: 0, author: platform };
  if (projectId === 'mara-b2b') {
    return [
      main,
      { name: 'feat/sammelrechnung', protected: false, ahead: 6, author: dev },
      { name: 'feat/preislisten-import', protected: false, ahead: 3, author: dev },
      { name: 'docs/adr-0019', protected: false, ahead: 2, author: jonas },
      { name: 'fix/teillieferung', protected: false, ahead: 1, author: lea },
    ];
  }
  if (projectId === 'plattform') {
    return [
      main,
      { name: 'renovate/cilium-1.19.x', protected: false, ahead: 1, author: renovate },
      { name: 'renovate/kubernetes-1.37', protected: false, ahead: 2, author: renovate },
      { name: 'docs/adr-0007', protected: false, ahead: 1, author: mara },
    ];
  }
  return [main];
}
