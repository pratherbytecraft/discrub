/**
 * 2.2.11: a Purge that loses answers from Discord. The real store, the
 * real discordService and discrub-core run against an MSW Discord, so the
 * retry in core, the app's hooks and the Purge loop are checked together.
 * One or two lost answers must cost nothing: every message is deleted
 * once, in order, and the run completes. Three stop the run.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { reportSleep, setNetworkRetry } from 'discrub-core/discord-service';
import type { Channel, Message, User } from 'discrub-core/types/discord-types';
import { server } from '@/test/msw/server';
import { store } from '@/app/store';
import { installNetworkRetry } from '@services/networkRetry';
import { resetDiscordService, storeReady } from '@services/discordService';
import { bulkPurgeDMs } from './purgeSlice';
import { setToken } from '@features/auth/authSlice';
import { setCurrentUser } from '@features/user/userSlice';
import { resetTask, selectDiscrubCancelled, selectRequestsRefusedStopped, setDiscrubPaused, setOperationHold } from '@features/app/appSlice';
import { clearStatusLog, selectStatusEntries } from '@features/status/statusSlice';

const API = 'https://discord.com/api/v10';
const ME = { id: '100', username: 'me' } as User;
const DM = { id: 'dm1', type: 1, recipients: [{ id: '200', username: 'friend' } as User] } as Channel;
const IDS = Array.from({ length: 12 }, (_, i) => String(9000 - i));

const message = (id: string): Message =>
  ({ id, type: 0, channel_id: DM.id, content: `m-${id}`, attachments: [], embeds: [], reactions: [], author: ME, timestamp: '2026-01-01T00:00:00.000Z' }) as unknown as Message;

describe('Purge with lost answers (2.2.11)', () => {
  let remaining: string[];
  let deleteCalls: string[];
  /** For each message id, how many of its next delete requests get no answer. */
  let lose: Record<string, number>;
  /** When true, a lost delete had already landed on Discord. */
  let landsAnyway: boolean;
  let uninstall: () => void;

  const setOnline = (online: boolean) =>
    Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });

  beforeEach(async () => {
    remaining = [...IDS];
    deleteCalls = [];
    lose = {};
    landsAnyway = false;
    setOnline(true);
    resetDiscordService();
    store.dispatch(resetTask());
    store.dispatch(clearStatusLog());
    store.dispatch(setToken('token'));
    store.dispatch(setCurrentUser(ME));
    store.dispatch({ type: 'app/updateAllSettings/fulfilled', payload: { ...store.getState().app.settings, searchDelay2: '0', deleteDelay2: '0', delayModifier2: '0' } });
    await storeReady();
    uninstall = installNetworkRetry(store, { sleepWatch: false });
    setNetworkRetry({ waitSecs: [0.05, 0.1] });

    const search = () => HttpResponse.json({ total_results: remaining.length, messages: remaining.slice(0, 25).map((id) => [message(id)]) });
    server.use(
      http.get(`${API}/channels/:channelId/messages/search`, search),
      http.get(`${API}/channels/:channelId/messages`, () => HttpResponse.json(remaining.slice(0, 50).map(message))),
      http.delete(`${API}/channels/:channelId/messages/:messageId`, ({ params }) => {
        const id = String(params.messageId);
        deleteCalls.push(id);
        if ((lose[id] ?? 0) > 0) {
          lose[id] -= 1;
          if (landsAnyway) remaining = remaining.filter((m) => m !== id);
          return HttpResponse.error();
        }
        if (!remaining.includes(id)) return HttpResponse.json({ message: 'Unknown Message', code: 10008 }, { status: 404 });
        remaining = remaining.filter((m) => m !== id);
        return new HttpResponse(null, { status: 204 });
      }),
    );
  });

  afterEach(() => {
    uninstall();
    store.dispatch(resetTask());
  });

  const run = () => store.dispatch(bulkPurgeDMs({ channels: [DM], config: { mode: 'messages', targetUserIds: [ME.id], retainAttachedMedia: false, deleteAttachmentsOnly: false } }));
  const lines = () => selectStatusEntries(store.getState()).map((e) => e.message);
  const count = (id: string) => deleteCalls.filter((c) => c === id).length;

  it('no lost answers: every message is deleted once', async () => {
    const result = await run();
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
    expect(deleteCalls.length).toBe(IDS.length);
    expect(lines().some((l) => l.includes('No answer from Discord'))).toBe(false);
  });

  it('one lost answer: the same message is tried again and nothing is skipped', async () => {
    lose = { [IDS[4]]: 1 };
    const result = await run();
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
    expect(count(IDS[4])).toBe(2);
    expect(deleteCalls.length).toBe(IDS.length + 1);
    // The retry is the very next request: nothing else went out during the wait.
    const at = deleteCalls.indexOf(IDS[4]);
    expect(deleteCalls[at + 1]).toBe(IDS[4]);
    expect(lines().filter((l) => l.startsWith('No answer from Discord. Trying again in'))).toHaveLength(1);
    expect(lines()).toContain('Discord answered, carrying on');
    expect(lines().some((l) => l.includes('HTTP ?') || l.includes("Couldn't delete"))).toBe(false);
    expect(selectDiscrubCancelled(store.getState())).toBe(false);
    expect(store.getState().app.operationHold ?? null).toBeNull();
  });

  it('two lost answers on one message, and one on another: all deleted, run completes', async () => {
    lose = { [IDS[2]]: 2, [IDS[9]]: 1 };
    const result = await run();
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
    expect(count(IDS[2])).toBe(3);
    expect(count(IDS[9])).toBe(2);
    expect(lines().filter((l) => l.startsWith('No answer from Discord. Trying again in'))).toHaveLength(3);
    expect(selectRequestsRefusedStopped(store.getState())).toBe(false);
  });

  it('a lost answer for a delete that had landed counts as deleted, not failed', async () => {
    landsAnyway = true;
    lose = { [IDS[3]]: 1 };
    const result = await run();
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
    expect(count(IDS[3])).toBe(2);
    expect(lines().some((l) => l.includes("Couldn't delete"))).toBe(false);
  });

  it('three lost answers: the run stops on that message and sends nothing after it', async () => {
    lose = { [IDS[5]]: 99 };
    await run();
    expect(count(IDS[5])).toBe(3);
    expect(deleteCalls.slice(-3)).toEqual([IDS[5], IDS[5], IDS[5]]);
    expect(remaining).toEqual(IDS.slice(5));
    expect(selectDiscrubCancelled(store.getState())).toBe(true);
    expect(selectRequestsRefusedStopped(store.getState())).toBe(true);
    expect(lines().some((l) => l.startsWith('Discord gave no answer 3 times in a row while your connection was up.'))).toBe(true);
    expect(lines().some((l) => l.includes('HTTP ?'))).toBe(false);
    expect(store.getState().app.operationHold ?? null).toBeNull();
  });

  describe('offline during the run', () => {
    let down: boolean;
    let droppedCalls: string[];
    const goOffline = () => { down = true; setOnline(false); };
    const goOnline = () => { down = false; setOnline(true); };
    const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const until = async (check: () => boolean, ms = 5000) => {
      const end = Date.now() + ms;
      while (!check() && Date.now() < end) await tick(20);
      expect(check()).toBe(true);
    };

    beforeEach(() => {
      down = false;
      droppedCalls = [];
      setNetworkRetry({ onlineSettleSecs: 0.05 });
      // Added last, so it sees every call first and lets it through while the connection is up.
      server.use(http.all(`${API}/*`, ({ request }) => {
        if (!down) return undefined;
        droppedCalls.push(`${request.method} ${new URL(request.url).pathname}`);
        return HttpResponse.error();
      }));
    });
    afterEach(() => { setOnline(true); });

    it('a delete that goes out while offline waits and is sent again: nothing is skipped or failed', async () => {
      // The connection drops as the fourth delete goes out.
      server.use(http.delete(`${API}/channels/:channelId/messages/${IDS[3]}`, () => {
        if (droppedCalls.length === 0 && !down) goOffline();
        return undefined;
      }));
      const done = run();
      await until(() => store.getState().app.operationHold?.kind === 'connectionWait');
      const sent = droppedCalls.length;
      await tick(600);
      // Nothing goes out while it waits, and the run has not moved on.
      expect(droppedCalls.length).toBe(sent);
      expect(remaining).toEqual(IDS.slice(3));
      expect(lines().filter((l) => l.startsWith("Couldn't delete"))).toEqual([]);
      goOnline();
      const result = await done;
      expect(result.payload).toMatchObject({ success: true });
      expect(remaining).toEqual([]);
      expect(lines().filter((l) => l === 'No connection. Waiting for it to come back')).toHaveLength(1);
      expect(lines().filter((l) => l === 'Connection is back, carrying on')).toHaveLength(1);
      expect(lines().some((l) => l.startsWith("Couldn't delete"))).toBe(false);
      expect(lines().some((l) => l.startsWith('No answer from Discord'))).toBe(false);
      expect(store.getState().app.operationHold ?? null).toBeNull();
      expect(selectRequestsRefusedStopped(store.getState())).toBe(false);
      expect(selectDiscrubCancelled(store.getState())).toBe(false);
      // Every message deleted exactly once on Discord's side; only the held one was sent twice.
      for (const id of IDS) expect(deleteCalls.filter((c) => c === id).length).toBe(1);
    });

    it('offline from the first search: the run waits, then deletes everything', async () => {
      goOffline();
      const done = run();
      await until(() => store.getState().app.operationHold?.kind === 'connectionWait');
      await tick(400);
      expect(deleteCalls).toEqual([]);
      expect(lines().some((l) => /retrying in/i.test(l))).toBe(false);
      goOnline();
      const result = await done;
      expect(result.payload).toMatchObject({ success: true });
      expect(remaining).toEqual([]);
    });

    it('the connection drops twice in one run: both waits end and nothing is skipped', async () => {
      let drops = 0;
      server.use(http.delete(`${API}/channels/:channelId/messages/:messageId`, ({ params }) => {
        const id = String(params.messageId);
        if (!down && ((id === IDS[2] && drops === 0) || (id === IDS[8] && drops === 1))) { drops += 1; goOffline(); }
        return undefined;
      }));
      const done = run();
      await until(() => store.getState().app.operationHold?.kind === 'connectionWait');
      goOnline();
      await until(() => drops === 2 && store.getState().app.operationHold?.kind === 'connectionWait');
      goOnline();
      const result = await done;
      expect(result.payload).toMatchObject({ success: true });
      expect(remaining).toEqual([]);
      expect(lines().filter((l) => l === 'No connection. Waiting for it to come back')).toHaveLength(2);
      expect(lines().some((l) => l.startsWith("Couldn't delete"))).toBe(false);
    });

    it('online again but Discord still gives no answer: the usual three tries, then the stop', async () => {
      server.use(http.delete(`${API}/channels/:channelId/messages/${IDS[1]}`, () => {
        if (!down && droppedCalls.length === 0) goOffline();
        return undefined;
      }));
      const done = run();
      await until(() => store.getState().app.operationHold?.kind === 'connectionWait');
      // The browser says online, the requests still get nothing.
      setOnline(true);
      await done;
      expect(selectRequestsRefusedStopped(store.getState()) || selectDiscrubCancelled(store.getState())).toBe(true);
      expect(lines().some((l) => l.startsWith('Discord gave no answer 3 times in a row'))).toBe(true);
      expect(remaining).toEqual(IDS.slice(1));
      // One try offline, then three online.
      expect(droppedCalls.filter((c) => c.endsWith(`/messages/${IDS[1]}`))).toHaveLength(4);
    });

    it('Stop during the wait ends the run at once', async () => {
      server.use(http.delete(`${API}/channels/:channelId/messages/${IDS[2]}`, () => {
        if (!down) goOffline();
        return undefined;
      }));
      const done = run();
      await until(() => store.getState().app.operationHold?.kind === 'connectionWait');
      const sent = droppedCalls.length;
      store.dispatch({ type: 'app/setDiscrubCancelled', payload: true });
      await done;
      expect(droppedCalls.length).toBe(sent);
      expect(remaining).toEqual(IDS.slice(2));
      expect(store.getState().app.operationHold ?? null).toBeNull();
      expect(selectRequestsRefusedStopped(store.getState())).toBe(false);
    });

    it('Pause during the wait: the connection coming back does not restart the run, Resume does', async () => {
      server.use(http.delete(`${API}/channels/:channelId/messages/${IDS[2]}`, () => {
        if (!down && droppedCalls.length === 0) goOffline();
        return undefined;
      }));
      const done = run();
      await until(() => store.getState().app.operationHold?.kind === 'connectionWait');
      store.dispatch(setDiscrubPaused(true));
      await tick(400);
      // Still offline: pausing is not read as the connection coming back.
      expect(lines()).not.toContain('Connection is back, carrying on');
      goOnline();
      await tick(600);
      expect(remaining).toEqual(IDS.slice(2));
      store.dispatch(setDiscrubPaused(false));
      const result = await done;
      expect(result.payload).toMatchObject({ success: true });
      expect(remaining).toEqual([]);
    });

    it('with nothing running, a call made offline fails at once and puts up no hold', async () => {
      goOffline();
      const { getDiscordService } = await import('@services/discordService');
      const started = Date.now();
      const result = await getDiscordService().getUser('token', '1');
      expect(result.success).toBe(false);
      expect(Date.now() - started).toBeLessThan(1000);
      expect(store.getState().app.operationHold ?? null).toBeNull();
      expect(lines()).not.toContain('No connection. Waiting for it to come back');
    });
  });

  it('Stop during a wait ends the run at once and the message is not tried again', async () => {
    setNetworkRetry({ waitSecs: [30, 30] });
    lose = { [IDS[0]]: 99 };
    const done = run();
    await new Promise((r) => setTimeout(r, 400));
    expect(count(IDS[0])).toBe(1);
    const started = Date.now();
    store.dispatch({ type: 'app/setDiscrubCancelled', payload: true });
    await done;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(count(IDS[0])).toBe(1);
    expect(selectRequestsRefusedStopped(store.getState())).toBe(false);
  });

  it('Pause during a wait holds the retry until Resume', async () => {
    setNetworkRetry({ waitSecs: [0.2, 0.2] });
    lose = { [IDS[0]]: 1 };
    const done = run();
    await new Promise((r) => setTimeout(r, 100));
    store.dispatch(setDiscrubPaused(true));
    await new Promise((r) => setTimeout(r, 800));
    expect(count(IDS[0])).toBe(1);
    store.dispatch(setDiscrubPaused(false));
    const result = await done;
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
    expect(count(IDS[0])).toBe(2);
  });

  it('Retry now ends the wait early', async () => {
    setNetworkRetry({ waitSecs: [30, 30] });
    lose = { [IDS[0]]: 1 };
    const done = run();
    await new Promise((r) => setTimeout(r, 400));
    const hold = store.getState().app.operationHold;
    expect(hold).toMatchObject({ kind: 'retryWait', attempt: 1, max: 2, stops: true });
    const started = Date.now();
    store.dispatch(setOperationHold(null));
    const result = await done;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
  });

  it('a sleep during a wait ends it, takes the retry hold down and the run completes', async () => {
    setNetworkRetry({ waitSecs: [30, 30] });
    lose = { [IDS[0]]: 1 };
    const done = run();
    await new Promise((r) => setTimeout(r, 400));
    expect(store.getState().app.operationHold).toMatchObject({ kind: 'retryWait', attempt: 1 });
    const started = Date.now();
    reportSleep(42 * 60_000);
    await new Promise((r) => setTimeout(r, 600));
    expect(store.getState().app.operationHold ?? null).toBeNull();
    const result = await done;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.payload).toMatchObject({ success: true });
    expect(remaining).toEqual([]);
    expect(count(IDS[0])).toBe(2);
    expect(lines()).toContain('This computer was asleep for 42 minutes. Carrying on');
    expect(lines()).not.toContain('Discord answered, carrying on');
  });

  it('calls sent together that all lose their answer write each wait and the stop once', async () => {
    server.use(http.get(`${API}/users/:userId`, () => HttpResponse.error()));
    const { getDiscordService } = await import('@services/discordService');
    const service = getDiscordService();
    await Promise.all(['1', '2', '3', '4'].map((id) => service.getUser('token', id)));
    const all = lines();
    expect(all.filter((l) => l === 'No answer from Discord. Trying again in 0.05 seconds')).toHaveLength(1);
    expect(all.filter((l) => l === 'No answer from Discord. Trying again in 0.1 seconds')).toHaveLength(1);
    expect(all.filter((l) => l.startsWith('Discord gave no answer 3 times in a row'))).toHaveLength(1);
    expect(store.getState().app.operationHold ?? null).toBeNull();
  });

  it('calls sent together that get their answer on the second try say so once', async () => {
    const seen: Record<string, number> = {};
    server.use(http.get(`${API}/users/:userId`, ({ params }) => {
      const id = String(params.userId);
      seen[id] = (seen[id] ?? 0) + 1;
      return seen[id] === 1 ? HttpResponse.error() : HttpResponse.json({ id, username: `u${id}` });
    }));
    const { getDiscordService } = await import('@services/discordService');
    const service = getDiscordService();
    const results = await Promise.all(['1', '2', '3', '4'].map((id) => service.getUser('token', id)));
    expect(results.every((r) => r.success)).toBe(true);
    const all = lines();
    expect(all.filter((l) => l.startsWith('No answer from Discord'))).toHaveLength(1);
    expect(all.filter((l) => l === 'Discord answered, carrying on')).toHaveLength(1);
    expect(selectRequestsRefusedStopped(store.getState())).toBe(false);
  });
});
