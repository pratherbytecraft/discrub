/**
 * Row measuring for the virtualized lists (2.2.13).
 *
 * Minimize hides the overlay's dialog, so everything in the iframe measures
 * 0 px while the app keeps running. A row that mounts then (a delete, a page
 * that lands) used to be recorded as 0 px tall, which left room for the next
 * row, which measured 0 too, until React stopped the chain with error 185
 * and the error page was waiting at restore. A hidden row keeps the height
 * the list already has for it. The library observes every measured row, so
 * the real height arrives as soon as the list is shown again.
 */
import type { Virtualizer } from '@tanstack/react-virtual';

/** A row's height, or the height the list already holds for it while the list is hidden. */
export const measureRow = <S extends Element, T extends Element>(
  el: T,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<S, T>,
): number => {
  const box = entry?.borderBoxSize?.[0];
  const height = box ? Math.round(box.blockSize) : (el as unknown as HTMLElement).offsetHeight;
  // Only a 0 is worth asking about, so a visible row costs no extra layout read.
  if (height > 0 || !instance.scrollElement || instance.scrollElement.getClientRects().length > 0) return height;
  return instance.measurementsCache[instance.indexFromElement(el)]?.size ?? height;
};
