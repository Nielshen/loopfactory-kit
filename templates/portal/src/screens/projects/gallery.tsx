import { useState } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { Segmented } from '@/components/segmented';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { GalleryItem, Project } from '@/data/contracts';
import { useLoad } from '@/data/source';

const FILTERS = [
  { id: 'alle', label: 'Alle' },
  { id: 'presentation', label: 'Präsentationen' },
  { id: 'video', label: 'Videos' },
  { id: 'image', label: 'Bilder' },
] as const;

const KIND: Record<GalleryItem['kind'], { icon: IconName; open: string }> = {
  presentation: { icon: 'overview', open: 'Präsentation öffnen' },
  video: { icon: 'monitoring', open: 'Video abspielen' },
  image: { icon: 'gallery', open: 'Bild öffnen' },
};

/** Galerie: presentations, videos and screenshots of the project. Previews are placeholders. */
export function Gallery({ project }: { project: Project }) {
  const items = useLoad((s) => s.gallery(project.id), `gallery:${project.id}`) ?? [];
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('alle');
  const shown = items.filter((i) => filter === 'alle' || i.kind === filter);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2.5">
        <Segmented label="Filter" options={FILTERS} value={filter} onChange={setFilter} />
        <span className="flex-1" />
        <Button size="sm" title="Der dev-agent erstellt Folien aus Docs und Fahrplan">
          + Präsentation
        </Button>
      </div>
      <ul aria-label="Galerie" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4 p-0">
        {shown.map((item) => (
          <li key={item.id} className="surface flex flex-col overflow-hidden">
            <a href={item.url} aria-label={`${KIND[item.kind].open}: ${item.title}`} className="flex aspect-video items-center justify-center bg-muted text-muted-foreground">
              <Icon name={KIND[item.kind].icon} size={28} />
            </a>
            <div className="flex flex-col gap-1.5 px-3.5 py-3">
              <strong className="text-sm font-[650]">{item.title}</strong>
              <span className="flex flex-wrap gap-1">
                {item.tags.map((t) => (
                  <Badge key={t.text} tone={t.tone} className="text-[11px]">
                    {t.text}
                  </Badge>
                ))}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
