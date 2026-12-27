import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useDroppable } from '@dnd-kit/core';
import type { Id, Section } from '@todoer/core';
import { client } from '../data/index.ts';
import { act } from '../shell/actions.ts';
import { DragArea } from './drag.tsx';
import type { Point } from './drag.tsx';
import { placeSection } from './sections.tsx';
import css from './screens.module.css';

/** Lets the headings of a TaskList be dragged to reorder the sections of a project. */
export function SectionDrag({ projectId, children }: { projectId: Id; children: ReactNode }): ReactNode {
  const area = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<number | null>(null);

  /** The section that would follow, and where the line is drawn, from the top of the list. */
  const gap = (at: Point): { before: Id | null; top: number } => {
    const origin = area.current!.getBoundingClientRect().top;
    const blocks = [...area.current!.querySelectorAll<HTMLElement>('[data-group]')].filter((b) => b.dataset.group !== 'none');
    for (const block of blocks) {
      const { top, height } = block.getBoundingClientRect();
      if (at.y < top + height / 2) return { before: block.dataset.group!, top: top - origin };
    }
    return { before: null, top: area.current!.clientHeight };
  };

  return (
    <DragArea<Section>
      find={(target) => {
        const head = target.closest<HTMLElement>('[data-group-head]');
        const section = client.getState().sections.get(head?.dataset.groupHead ?? '');
        return head && section?.projectId === projectId ? { element: head, item: section } : null;
      }}
      onMove={(_section, over, at) => setLine(over === null ? null : gap(at).top)}
      onDrop={(section, _over, at) => {
        const command = placeSection(client.getState(), section.id, gap(at).before);
        if (command) act(command);
      }}
      onEnd={() => setLine(null)}
      preview={(section) => <div className={css.sectionPreview}>{section.name}</div>}
    >
      <DropArea area={area} line={line}>{children}</DropArea>
    </DragArea>
  );
}

function DropArea({ area, line, children }: { area: { current: HTMLDivElement | null }; line: number | null; children: ReactNode }): ReactNode {
  const { setNodeRef } = useDroppable({ id: 'sections' });
  return (
    <div
      className={css.sectionArea}
      ref={(element) => {
        area.current = element;
        setNodeRef(element);
      }}
    >
      {children}
      {line !== null && <div className={css.sectionLine} style={{ top: line }} />}
    </div>
  );
}
