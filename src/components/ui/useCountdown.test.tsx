import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useCountdown } from './PauseResumeControls';

/** Renders the hook and keeps what every render returned, the first frame included. */
function setup(initial: number | null) {
  const seen: string[] = [];
  function Probe({ until }: { until: number | null }) {
    seen.push(useCountdown(until));
    return null;
  }
  const view = render(<Probe until={initial} />);
  return { seen, show: (until: number | null) => view.rerender(<Probe until={until} />) };
}

describe('useCountdown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is empty with no wait', () => {
    vi.useFakeTimers();
    const { seen } = setup(null);
    expect(seen).toEqual(['']);
  });

  it('the first frame of a wait counts from now, not from when the page opened (2.2.11)', () => {
    // The VM pass caught "Retrying in 2:54" for a quarter second before "Retrying in 10 s":
    // the clock was read at mount, 164 seconds before the wait began.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'));
    const { seen, show } = setup(null);
    vi.setSystemTime(new Date('2026-12-02T09:02:44Z'));
    seen.length = 0;
    act(() => show(Date.now() + 10_000));
    expect(seen.length).toBeGreaterThan(0);
    for (const frame of seen) expect(frame).toBe('10 s');
  });

  it('a second wait after the first one ended starts right as well', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'));
    const { seen, show } = setup(Date.now() + 10_000);
    act(() => { vi.advanceTimersByTime(10_000); });
    act(() => show(null));
    act(() => { vi.advanceTimersByTime(300_000); });
    seen.length = 0;
    act(() => show(Date.now() + 30_000));
    for (const frame of seen) expect(frame).toBe('30 s');
  });

  it('ticks down once a second and reads minutes past a minute', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'));
    const { seen, show } = setup(Date.now() + 90_000);
    expect(seen[seen.length - 1]).toBe('1:30');
    act(() => { vi.advanceTimersByTime(31_000); });
    expect(seen[seen.length - 1]).toBe('59 s');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(seen[seen.length - 1]).toBe('0 s');
    act(() => show(null));
    expect(seen[seen.length - 1]).toBe('');
  });
});
