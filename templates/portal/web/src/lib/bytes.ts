const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** "980 B", "1,2 MB", "5 GB": sizes in decimal units, German style. */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: digits }).format(value)} ${UNITS[unit]}`;
}

const OFFICE: Readonly<Record<string, string>> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PPTX',
};

/** "PDF", "PNG", "MP4": a short label for a content type. */
export function typeLabel(type: string): string {
  if (OFFICE[type] !== undefined) return OFFICE[type];
  const sub = type.split('/')[1] ?? type;
  if (sub === 'plain') return 'Text';
  if (sub === 'jpeg') return 'JPG';
  if (sub === 'mpeg') return 'MP3';
  return sub.replace(/^x-/, '').split(/[.+]/)[0]?.toUpperCase() ?? type;
}

/** "PDF, Bilder, Office, Video": what the limits accept, in a few words. */
export function acceptedLine(patterns: readonly string[]): string {
  const groups = new Set<string>();
  for (const p of patterns) {
    if (p.startsWith('image/')) groups.add('Bilder');
    else if (p.startsWith('video/')) groups.add('Video');
    else if (p.startsWith('audio/')) groups.add('Audio');
    else if (p === 'application/pdf') groups.add('PDF');
    else if (OFFICE[p] !== undefined) groups.add('Office');
    else if (p.startsWith('text/')) groups.add('Text');
    else groups.add(typeLabel(p));
  }
  return [...groups].join(', ');
}
