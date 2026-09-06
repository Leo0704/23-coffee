import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { adminApi } from '../api';

export function reorderById<T extends { id: number }>(list: T[], fromId: number, toId: number): T[] | null {
  const from = list.findIndex((x) => x.id === fromId);
  const to = list.findIndex((x) => x.id === toId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export const persistCatOrder = (items: { id: number }[]) =>
  Promise.all(items.map((c, i) => adminApi.updateCategory(c.id, { sortOrder: i + 1 })));

/** 按住拖到同组另一个条目上。点删除/按钮请加 data-no-drag。 */
export function usePointerReorder() {
  const draggingRef = useRef(false);

  const bind = (opts: {
    id: number;
    group: string;
    onOver: (overId: number) => void;
    onCommit: () => void;
  }) => ({
    'data-sort-id': String(opts.id),
    'data-sort-group': opts.group,
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const fromId = opts.id;
      const group = opts.group;
      let moved = false;

      const onMove = (ev: PointerEvent) => {
        if (!moved) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 8) return;
          moved = true;
          draggingRef.current = true;
        }
        ev.preventDefault();
        const node = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)
          ?.closest('[data-sort-id]') as HTMLElement | null;
        if (!node || node.dataset.sortGroup !== group) return;
        const overId = Number(node.dataset.sortId);
        if (!overId || overId === fromId) return;
        opts.onOver(overId);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (moved) opts.onCommit();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
  });

  const swallowClick = () => {
    if (!draggingRef.current) return false;
    draggingRef.current = false;
    return true;
  };

  return { bind, swallowClick };
}
