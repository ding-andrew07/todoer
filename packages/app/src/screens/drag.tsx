/** Dragging in the calendar and on the board, on top of dnd-kit. */
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, RefObject, TouchEvent } from 'react';
import { DndContext, DragOverlay, MouseSensor, pointerWithin, TouchSensor, useDraggable, useSensor, useSensors } from '@dnd-kit/core';
import type { CollisionDetection, Modifier } from '@dnd-kit/core';
import { getEventCoordinates } from '@dnd-kit/utilities';
import type { Id } from '@todoer/core';
import { isHold, setDragging as setAnyDragging } from '../tasks/drag-state.ts';

export interface Point {
  x: number;
  y: number;
}

interface DragAreaProps<T> {
  /** What a press on this element would drag. Null leaves the press alone. */
  find: (target: Element) => { element: HTMLElement; item: T } | null;
  /** `over` is the id of the droppable under the pointer, given in window coordinates by `at`. */
  onMove?: (item: T, over: string | null, at: Point) => void;
  onDrop: (item: T, over: string, at: Point) => void;
  /** Takes items dropped on a project in the sidebar. Says whether this one can go there. */
  onProject?: { accepts: (item: T) => boolean; drop: (item: T, projectId: Id) => void };
  /** A finger was held on it and let go in the same place. */
  onHold?: (element: HTMLElement) => void;
  /** After a drop and after a cancelled drag. */
  onEnd?: () => void;
  /** Scrolls by itself, and what is scrolled out of it is no drop target. */
  view?: RefObject<HTMLElement | null>;
  /** Follows the pointer. */
  preview: (item: T) => ReactNode;
  className?: string;
  children: ReactNode;
}

interface LayerDrag {
  dragging: boolean;
  onMouseDown: (event: MouseEvent) => void;
  ended: RefObject<((dropped: boolean) => void) | null>;
}

const LayerDragContext = createContext<LayerDrag | null>(null);

/**
 * For a popover opened inside a DragArea, whose items can be dragged out of it. Layers keep mouse
 * presses from the page, so its content has to hand them over with `onMouseDown`; touches arrive by
 * themselves. Hide the popover while `dragging`, but keep it: a touch ends with its element.
 */
export function useLayerDrag(onEnd: (dropped: boolean) => void): Pick<LayerDrag, 'dragging' | 'onMouseDown'> {
  const area = use(LayerDragContext);
  if (!area) throw new Error('useLayerDrag needs a DragArea around it');
  const { ended } = area;
  useEffect(() => {
    ended.current = onEnd;
    return () => {
      ended.current = null;
    };
  });
  return area;
}

/**
 * Everything draggable inside is found from the pressed element, so rows drawn by other components,
 * such as TaskList, can be dragged without knowing about it. Drop targets use useDroppable.
 */
export function DragArea<T>({ find, onMove, onDrop, onProject, onHold, onEnd, view, preview, className, children }: DragAreaProps<T>): ReactNode {
  const [dragging, setDragging] = useState<{ item: T } | null>(null);
  const pressed = useRef<T | null>(null);
  const element = useRef<HTMLElement | null>(null);
  const active = useRef(false);
  const ended = useRef<((dropped: boolean) => void) | null>(null);
  const pointer = useRef<{ at: Point; over: string | null }>({ at: { x: 0, y: 0 }, over: null });
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 6 } }),
  );
  // The events of dnd-kit report distances that include scrolling; only this gets the real position.
  const detect = useCallback<CollisionDetection>((args) => {
    const box = view?.current?.getBoundingClientRect();
    const at = args.pointerCoordinates;
    const outside = box && at && (at.x < box.left || at.x > box.right || at.y < box.top || at.y > box.bottom);
    const hits = outside ? [] : pointerWithin(args);
    if (args.pointerCoordinates) {
      pointer.current = { at: args.pointerCoordinates, over: hits[0] ? String(hits[0].id) : null };
    }
    return hits;
  }, [view]);
  const autoScroll = useMemo(() => ({ canScroll: (element: Element) => element !== view?.current }), [view]);

  const project = useRef<HTMLElement | null>(null);
  const markProject = (element: HTMLElement | null): void => {
    if (project.current === element) return;
    project.current?.removeAttribute('data-task-over');
    element?.setAttribute('data-task-over', '');
    project.current = element;
  };
  const move = (): void => {
    const item = pressed.current;
    if (item === null) return;
    const { at, over } = pointer.current;
    if (onProject?.accepts(item)) markProject(projectAt(at));
    onMove?.(item, project.current ? null : over, at);
  };
  const end = (dropped: boolean): void => {
    const item = pressed.current;
    const { over, at } = pointer.current;
    const projectId = project.current?.dataset.projectDrop;
    markProject(null);
    pressed.current = null;
    active.current = false;
    pointer.current = { at, over: null };
    setDragging(null);
    setAnyDragging(false);
    element.current?.removeAttribute('data-moving');
    if (dropped && item !== null) {
      if (projectId !== undefined) onProject?.drop(item, projectId);
      else if (over !== null) onDrop(item, over, at);
    }
    onEnd?.();
    ended.current?.(dropped);
  };

  // The screen may change under a drag. Letting go must then not drop anything into whatever is there now.
  const cancel = useRef(end);
  useEffect(() => {
    cancel.current = end;
  });
  useEffect(() => () => {
    if (active.current) cancel.current(false);
  }, []);

  return (
    <DndContext
      sensors={sensors} collisionDetection={detect} autoScroll={autoScroll}
      onDragStart={() => {
        if (pressed.current === null) return;
        active.current = true;
        setDragging({ item: pressed.current });
        // Rows then ignore the swipe and the right click that a long touch also causes.
        setAnyDragging(true);
        element.current?.setAttribute('data-moving', '');
      }}
      onDragMove={move} onDragOver={move} onDragEnd={({ activatorEvent, delta }) => {
        const held = isHold(activatorEvent, delta) ? element.current : null;
        end(held === null);
        if (held) onHold?.(held);
      }} onDragCancel={() => end(false)}
    >
      <Source
        className={className} dragging={dragging !== null} ended={ended}
        onPress={(target) => {
          const found = find(target);
          if (!found) return null;
          pressed.current = found.item;
          element.current = found.element;
          return found.element;
        }}
      >
        {children}
      </Source>
      <DragOverlay dropAnimation={null} modifiers={[besidePointer]} style={{ width: 'auto', height: 'auto' }}>
        {dragging && preview(dragging.item)}
      </DragOverlay>
    </DndContext>
  );
}

/** The preview lies under the pointer as well. DragLayer in src/tasks looks for the same mark. */
const projectAt = ({ x, y }: Point): HTMLElement | null =>
  document.elementsFromPoint(x, y).map((e) => e.closest<HTMLElement>('[data-project-drop]')).find((e) => e !== null) ?? null;

const besidePointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  const start = activatorEvent && getEventCoordinates(activatorEvent);
  if (!start || !activeNodeRect) return transform;
  return {
    ...transform,
    x: transform.x + start.x - activeNodeRect.left - 12,
    y: transform.y + start.y - activeNodeRect.top - 10,
  };
};

interface SourceProps {
  onPress: (target: Element) => HTMLElement | null;
  className?: string;
  dragging: boolean;
  ended: LayerDrag['ended'];
  children: ReactNode;
}

function Source({ onPress, className, dragging, ended, children }: SourceProps): ReactNode {
  const { setNodeRef, listeners } = useDraggable({ id: 'pressed' });
  const press = (name: 'onMouseDown' | 'onTouchStart') => (event: MouseEvent | TouchEvent): void => {
    const element = onPress(event.target as Element);
    if (!element) return;
    setNodeRef(element);
    listeners?.[name]?.(event);
  };
  const pressMouse = press('onMouseDown');
  const latest = useRef(pressMouse);
  useEffect(() => {
    latest.current = pressMouse;
  });
  // The same object throughout a drag, so that not every movement draws the month again.
  const layer = useMemo<LayerDrag>(() => ({ dragging, ended, onMouseDown: (event) => latest.current(event) }), [dragging, ended]);
  return (
    <LayerDragContext value={layer}>
      <div className={className} onMouseDown={pressMouse} onTouchStart={press('onTouchStart')}>{children}</div>
    </LayerDragContext>
  );
}
