import { describe, it, expect, vi } from 'vitest';
import type { Virtualizer } from '@tanstack/react-virtual';
import { measureRow } from './measureRow';

const rowOf = (index: number, offsetHeight: number) => {
  const el = document.createElement('div');
  el.setAttribute('data-index', String(index));
  Object.defineProperty(el, 'offsetHeight', { value: offsetHeight });
  return el;
};

const listOf = (shown: boolean, sizes: number[]) => {
  const getClientRects = vi.fn(() => (shown ? [{}] : []));
  const instance = {
    scrollElement: { getClientRects },
    measurementsCache: sizes.map((size, index) => ({ index, size })),
    indexFromElement: (el: Element) => Number(el.getAttribute('data-index')),
  } as unknown as Virtualizer<Element, Element>;
  return { instance, getClientRects };
};

const entryOf = (blockSize: number) => ({ borderBoxSize: [{ blockSize, inlineSize: 100 }] }) as unknown as ResizeObserverEntry;

describe('measureRow', () => {
  it('reads a visible row from the element, or from the observer entry when there is one', () => {
    const { instance, getClientRects } = listOf(true, [160]);
    expect(measureRow(rowOf(0, 72), undefined, instance)).toBe(72);
    expect(measureRow(rowOf(0, 72), entryOf(88.4), instance)).toBe(88);
    expect(getClientRects).not.toHaveBeenCalled();
  });

  it('keeps the height the list holds while the list is hidden', () => {
    const { instance } = listOf(false, [160, 91]);
    expect(measureRow(rowOf(1, 0), undefined, instance)).toBe(91);
    expect(measureRow(rowOf(1, 0), entryOf(0), instance)).toBe(91);
  });

  it('believes a row that is really 0 px tall in a visible list', () => {
    const { instance } = listOf(true, [160]);
    expect(measureRow(rowOf(0, 0), undefined, instance)).toBe(0);
  });

  it('answers 0 for a hidden row the list knows nothing about', () => {
    const { instance } = listOf(false, []);
    expect(measureRow(rowOf(5, 0), undefined, instance)).toBe(0);
  });
});
