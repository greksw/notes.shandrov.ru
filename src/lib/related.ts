import type { CollectionEntry } from 'astro:content';

type Note = CollectionEntry<'notes'>;
const slug = (note: Note) => note.id.replace(/^ru\//, '');
const tags = (note: Note) => new Set(note.data.tags.map(t => t.trim().toLowerCase()).filter(Boolean));

// Curated matches only. Do not send unrelated articles to a generic portfolio page.
const cases: [RegExp, string, string, string][] = [
  [/picasso-/, 'picasso-importer', 'Picasso Importer на TrueNAS', 'Picasso Importer on TrueNAS'],
  [/veyon-/, 'veyon-fleet-v16', 'Миграция Veyon на 82 компьютерах', 'Migrating 82 PCs to Veyon Fleet'],
  [/proxmox-netbox-/, 'proxmox-netbox-inventory', 'Инвентаризация Proxmox в NetBox', 'Proxmox inventory in NetBox'],
  [/^proxmox\/|^storage\/ceph-/, 'proxmox-ceph-platform', 'Платформа Proxmox и Ceph', 'Proxmox and Ceph platform'],
  [/snmp-exporter-/, 'nas-monitoring', 'Мониторинг NAS по SNMP', 'NAS monitoring with SNMP'],
  [/mailcow-flatcurve-/, 'mailcow-fts', 'Полнотекстовый поиск в Mailcow', 'Full-text search in Mailcow'],
  [/^networking\/(mikrotik-|pfsense-)/, 'multi-site-infrastructure', 'Сеть нескольких площадок', 'Multi-site infrastructure'],
  [/^windows\/(gpo-|windows-server-)/, 'infrastructure-deployment', 'Развёртывание инфраструктуры', 'Infrastructure deployment'],
  [/^automation\//, 'infrastructure-automation', 'Автоматизация инфраструктуры', 'Infrastructure automation'],
  [/^monitoring\/.*(prometheus|exporter|observability|grafana|wazuh)/, 'observability-platform', 'Платформа наблюдаемости', 'Observability platform'],
];

export function projectFor(note: Note) {
  const match = cases.find(([pattern]) => pattern.test(slug(note)));
  if (!match) return;
  const ru = note.data.lang === 'ru';
  const href = 'https://shandrov.ru' + (ru ? '' : '/en') + '/projects/' + match[1] + '/';
  if (!note.body?.includes(href)) return { href, title: ru ? match[2] : match[3] };
}

export function rankRelated(notes: Note[]) {
  const entries = notes.map(n => ({ n, labels: tags(n) }));
  const frequency = new Map<string, number>();
  for (const { labels } of entries) {
    for (const t of labels) frequency.set(t, (frequency.get(t) ?? 0) + 1);
  }
  const project = (n: Note) => cases.find(([pattern]) => pattern.test(slug(n)))?.[1];
  return (note: Note) => {
    const own = tags(note);
    const currentCase = project(note);
    return entries.filter(({ n }) => n.id !== note.id && n.data.lang === note.data.lang)
      .map(({ n, labels }) => {
        // Specific technologies outweigh broad tags such as "linux".
        let score = n.data.category === note.data.category ? 2 : 0;
        for (const t of labels) {
          if (own.has(t)) score += Math.log(1 + notes.length / (frequency.get(t) ?? 1));
        }
        // Prefer material from the same case, especially within a series.
        if (currentCase && currentCase === project(n)) score += 3;
        if (n.data.status === 'legacy' && note.data.status !== 'legacy') score *= 0.5;
        return { n, score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || b.n.data.updated.valueOf() - a.n.data.updated.valueOf()
        || a.n.id.localeCompare(b.n.id))
      .slice(0, 3).map(({ n }) => n);
  };
}
