import type { ReactNode } from 'react';
import { t } from '@/text';

/** A module that is not built yet: its place in the console, nothing more. */
export function Stub({ title, headingLevel = 1, children }: { title: string; headingLevel?: 1 | 2; children?: ReactNode }) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const body = (
    <section className="surface flex flex-col gap-2 p-6">
      <Heading className="m-0 text-[22px] font-[650] tracking-tight">{title}</Heading>
      <p className="m-0 text-muted-foreground">
        {t('shell.stub')} {children}
      </p>
    </section>
  );
  return headingLevel === 1 ? <main className="mx-auto box-border flex max-w-[1360px] flex-col gap-4 px-8 pb-14 pt-6">{body}</main> : body;
}
