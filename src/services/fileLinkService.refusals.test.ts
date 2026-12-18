import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRateLimitState } from 'discrub-core/discord-service';
import { store } from '@/app/store';
import { getDiscordService, resetDiscordService, storeReady } from '@services/discordService';
import { fileLinkToShow, refreshFileLinks, requestFileLinks, resetFileLinks } from './fileLinkService';

// The real service and store: what a refused link call does to the rest of the app.
const old = (id: number) => `https://cdn.discordapp.com/attachments/1/${id}/a.png?ex=65000000&hm=x`;
const MINUTE = 60_000;
let answer: () => Response;
let calls = 0;
let token = 'one';

const scroll = async (from: number, count: number) => {
  for (let i = from; i < from + count; i++) {
    requestFileLinks([old(i)]);
    await vi.advanceTimersByTimeAsync(900);
  }
};

describe('link calls Discord turns down', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    resetFileLinks();
    resetDiscordService();
    resetRateLimitState();
    await storeReady();
    calls = 0;
    token = 'one';
    const real = store.getState.bind(store);
    vi.spyOn(store, 'getState').mockImplementation(() => ({ ...real(), auth: { ...real().auth, token } }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store.dispatch({ type: 'app/setDiscrubCancelled', payload: false });
    vi.stubGlobal('fetch', async (url: unknown) => {
      if (!String(url).includes('refresh-urls')) return new Response('{}', { status: 200 });
      calls += 1;
      return answer();
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a rate limit on screen never stops a job, and the links rest for 10 minutes', async () => {
    answer = () => new Response(JSON.stringify({ retry_after: 120 }), { status: 429 });
    await scroll(0, 100);
    expect(calls).toBe(1);
    expect(store.getState().app.discrubCancelled).toBe(false);
    // The old address is drawn, as before, instead of an empty space.
    expect(fileLinkToShow(old(0))).toBe(old(0));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await scroll(200, 1);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(calls).toBe(2);
  });

  it('a short rate limit on screen is not tried again, so a running job waits once', async () => {
    answer = () => new Response(JSON.stringify({ retry_after: 0.5 }), { status: 429 });
    requestFileLinks([old(0)]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(calls).toBe(1);
    expect(fileLinkToShow(old(0))).toBe(old(0));
  });

  it('rests longer when Discord asks for longer', async () => {
    answer = () => new Response(JSON.stringify({ retry_after: 1800 }), { status: 429 });
    await scroll(0, 1);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    await scroll(10, 5);
    expect(calls).toBe(1);
  });

  it('no answer rests for an hour and stops nothing', async () => {
    answer = () => { throw new TypeError('Failed to fetch'); };
    await scroll(0, 100);
    expect(calls).toBe(1);
    expect(store.getState().app.discrubCancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    await scroll(200, 1);
    expect(calls).toBe(2);
  });

  it('a failure while a job is being cancelled does not start the hour', async () => {
    answer = () => { throw new TypeError('Failed to fetch'); };
    store.dispatch({ type: 'app/setDiscrubCancelled', payload: true });
    await scroll(0, 1);
    store.dispatch({ type: 'app/setDiscrubCancelled', payload: false });
    await scroll(10, 1);
    expect(calls).toBe(2);
  });

  it.each([401, 403])('after a %i nothing is asked until the next sign in', async (status) => {
    answer = () => new Response('{}', { status });
    await scroll(0, 50);
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    await scroll(100, 5);
    expect(calls).toBe(1);
    token = 'two';
    await scroll(200, 1);
    expect(calls).toBe(2);
  });

  it('an export still stops when its own link call is turned down', async () => {
    getDiscordService(store.getState().app.settings ?? undefined);
    answer = () => new Response(JSON.stringify({ retry_after: 120 }), { status: 429 });
    const run = refreshFileLinks([old(1)]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await run;
    expect(store.getState().app.discrubCancelled).toBe(true);
    store.dispatch({ type: 'app/setDiscrubCancelled', payload: false });
  });
});
