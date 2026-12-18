/**
 * The real virtualizer against a list that goes hidden (2.2.13). jsdom has no
 * layout, so the heights come from stubs: 80 px while shown, 0 while hidden,
 * and no resize event, which is what the extension's iframe gets on Minimize.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCallback, useRef } from 'react';
import { act, render } from '@testing-library/react';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { measureRow } from './measureRow';

let hidden = false;
type Measure = (el: Element, entry: ResizeObserverEntry | undefined, instance: Virtualizer<HTMLDivElement, Element>) => number;

const List = ({ ids, measure }: { ids: number[]; measure: Measure }) => {
  const parentRef = useRef<HTMLDivElement>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const virtualizer = useVirtualizer({
    count: ids.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 80,
    measureElement: measure,
    overscan: 5,
    getItemKey: useCallback((index: number) => idsRef.current[index], []),
    initialOffset: 0,
    observeElementRect: (_instance, cb) => { cb({ width: 400, height: 400 }); },
  });
  return (
    <div ref={parentRef}>
      {virtualizer.getVirtualItems().map((item) => (
        <div key={item.key} data-index={item.index} data-row ref={virtualizer.measureElement} />
      ))}
    </div>
  );
};

const ids = Array.from({ length: 3000 }, (_, i) => i);

describe('a virtualized list while Discrub is minimized', () => {
  beforeEach(() => {
    hidden = false;
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => (hidden ? 0 : 80));
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => (hidden ? [] : [{}]) as unknown as DOMRectList);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('draws the same number of rows when the rows on screen are replaced while hidden', () => {
    const { container, rerender } = render(<List ids={ids} measure={measureRow} />);
    const before = container.querySelectorAll('[data-row]').length;
    expect(before).toBeGreaterThan(5);
    hidden = true;
    act(() => rerender(<List ids={ids.slice(100)} measure={measureRow} />));
    expect(container.querySelectorAll('[data-row]')).toHaveLength(before);
  });

  it('runs away without it, which is React error 185', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const plain: Measure = (el) => (el as HTMLElement).offsetHeight;
    const { rerender } = render(<List ids={ids} measure={plain} />);
    hidden = true;
    expect(() => act(() => rerender(<List ids={ids.slice(100)} measure={plain} />))).toThrow(/Maximum update depth/);
  });
});
