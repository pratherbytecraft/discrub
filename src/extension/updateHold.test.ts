import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  announcePageOpen,
  PAGE_CLOSED,
  PAGE_CLOSE_SETTLE_MS,
  PAGE_OPEN_CHECK,
  setupUpdateHold,
  UPDATE_PENDING_KEY,
} from './updateHold';

type Listener = (...args: any[]) => unknown;

/** A small stand-in for the parts of `chrome` the update hold touches. */
const fakeChrome = () => {
  const stored = new Map<string, unknown>();
  const listeners = { update: [] as Listener[], message: [] as Listener[], installed: [] as Listener[] };
  /** What an open page would answer, or undefined when no page is open. */
  let pageAnswer: { open: boolean } | undefined;
  /** Discord tabs by id, each with what a `tabs.sendMessage` to it answers. */
  const discordTabs = new Map<number, { open: boolean } | undefined>();
  const chromeMock = {
    tabs: {
      query: vi.fn((_info: unknown, callback: (tabs: Array<{ id: number }>) => void) => {
        callback([...discordTabs.keys()].map((id) => ({ id })));
      }),
      sendMessage: vi.fn((id: number, _message: unknown, callback?: (response?: unknown) => void) => {
        callback?.(discordTabs.get(id));
      }),
    },
    runtime: {
      id: 'test',
      lastError: undefined as { message: string } | undefined,
      reload: vi.fn(),
      getManifest: () => ({ version: '2.2.10' }),
      sendMessage: vi.fn((_message: unknown, callback?: (response?: unknown) => void) => {
        callback?.(pageAnswer);
        return Promise.resolve(pageAnswer);
      }),
      onUpdateAvailable: { addListener: (l: Listener) => listeners.update.push(l) },
      onMessage: { addListener: (l: Listener) => listeners.message.push(l) },
      onInstalled: { addListener: (l: Listener) => listeners.installed.push(l) },
    },
    storage: {
      local: {
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.entries(items).forEach(([k, v]) => stored.set(k, v));
        }),
        get: vi.fn(async (key: string) => (stored.has(key) ? { [key]: stored.get(key) } : {})),
        remove: vi.fn(async (key: string) => {
          stored.delete(key);
        }),
      },
    },
  };
  return {
    chromeMock,
    stored,
    listeners,
    setPageOpen: (open: boolean) => {
      pageAnswer = open ? { open: true } : undefined;
    },
    /** A Discord tab; `open` says whether Discrub is open inside it. */
    setDiscordTab: (id: number, open: boolean) => {
      discordTabs.set(id, open ? { open: true } : undefined);
    },
  };
};

describe('update hold, background side', () => {
  let env: ReturnType<typeof fakeChrome>;

  beforeEach(() => {
    vi.useFakeTimers();
    env = fakeChrome();
    vi.stubGlobal('chrome', env.chromeMock);
    setupUpdateHold();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('listens for an update so the browser does not reload the extension by itself', () => {
    expect(env.listeners.update).toHaveLength(1);
  });

  it('installs the update at once when no Discrub page is open', async () => {
    env.setPageOpen(false);
    env.listeners.update[0]({ version: '2.2.11' });
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('holds the update while a Discrub page is open and remembers the version', async () => {
    env.setPageOpen(true);
    env.listeners.update[0]({ version: '2.2.11' });
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
    expect(env.stored.get(UPDATE_PENDING_KEY)).toBe('2.2.11');
  });

  it('installs a held update once the last page has closed', async () => {
    env.setPageOpen(true);
    env.listeners.update[0]({ version: '2.2.11' });
    await vi.runAllTimersAsync();
    env.setPageOpen(false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.advanceTimersByTimeAsync(PAGE_CLOSE_SETTLE_MS - 1);
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(env.chromeMock.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('keeps holding when one page closes and another is still open', async () => {
    env.setPageOpen(true);
    env.listeners.update[0]({ version: '2.2.11' });
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
  });

  it('does not reload on a page close when no update is waiting', async () => {
    env.setPageOpen(false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
  });

  it('drops the mark before it reloads, so one mark gives one reload', async () => {
    env.setPageOpen(true);
    env.listeners.update[0]({ version: '2.2.11' });
    await vi.runAllTimersAsync();
    env.setPageOpen(false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.runAllTimersAsync();
    expect(env.stored.has(UPDATE_PENDING_KEY)).toBe(false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload for a version that is already running', async () => {
    env.stored.set(UPDATE_PENDING_KEY, '2.2.10');
    env.setPageOpen(false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
    expect(env.stored.has(UPDATE_PENDING_KEY)).toBe(false);
  });

  it('leaves no mark when the update installs at once', async () => {
    env.setPageOpen(false);
    env.listeners.update[0]({ version: '2.2.11' });
    await vi.runAllTimersAsync();
    expect(env.stored.has(UPDATE_PENDING_KEY)).toBe(false);
  });

  it('holds the update when Discrub is open inside a Discord tab that only a tab message reaches (Firefox)', async () => {
    env.setPageOpen(false);
    env.setDiscordTab(7, true);
    env.listeners.update[0]({ version: '2.2.12' });
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
    expect(env.stored.get(UPDATE_PENDING_KEY)).toBe('2.2.12');
    expect(env.chromeMock.tabs.sendMessage).toHaveBeenCalledWith(7, { action: PAGE_OPEN_CHECK }, expect.any(Function));
  });

  it('asks every Discord tab and holds when any one of them has Discrub open', async () => {
    env.setPageOpen(false);
    env.setDiscordTab(1, false);
    env.setDiscordTab(2, true);
    env.setDiscordTab(3, false);
    env.listeners.update[0]({ version: '2.2.12' });
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
  });

  it('installs at once when Discord tabs are open but none has Discrub open', async () => {
    env.setPageOpen(false);
    env.setDiscordTab(1, false);
    env.setDiscordTab(2, false);
    env.listeners.update[0]({ version: '2.2.12' });
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('installs a held update once Discrub is closed in the Discord tab', async () => {
    env.setPageOpen(false);
    env.setDiscordTab(7, true);
    env.listeners.update[0]({ version: '2.2.12' });
    await vi.runAllTimersAsync();
    env.setDiscordTab(7, false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.advanceTimersByTimeAsync(PAGE_CLOSE_SETTLE_MS);
    expect(env.chromeMock.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads once when the page and the content script both say the overlay closed', async () => {
    env.setPageOpen(false);
    env.setDiscordTab(7, true);
    env.listeners.update[0]({ version: '2.2.12' });
    await vi.runAllTimersAsync();
    env.setDiscordTab(7, false);
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    env.listeners.message.forEach((l) => l({ action: PAGE_CLOSED }, {}, vi.fn()));
    await vi.runAllTimersAsync();
    expect(env.chromeMock.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('does not ask the tabs when a page already answered', async () => {
    env.setPageOpen(true);
    env.setDiscordTab(7, false);
    env.listeners.update[0]({ version: '2.2.12' });
    await vi.runAllTimersAsync();
    expect(env.chromeMock.tabs.query).not.toHaveBeenCalled();
    expect(env.chromeMock.runtime.reload).not.toHaveBeenCalled();
  });

  it('forgets the waiting version once an install or update has happened', async () => {
    env.stored.set(UPDATE_PENDING_KEY, '2.2.11');
    env.listeners.installed[0]({ reason: 'update' });
    await vi.runAllTimersAsync();
    expect(env.stored.has(UPDATE_PENDING_KEY)).toBe(false);
  });
});

describe('update hold, page side', () => {
  let env: ReturnType<typeof fakeChrome>;

  beforeEach(() => {
    env = fakeChrome();
    vi.stubGlobal('chrome', env.chromeMock);
    announcePageOpen();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('answers the background check while open and ignores other messages', () => {
    const respond = vi.fn();
    env.listeners.message[0]({ action: PAGE_OPEN_CHECK }, {}, respond);
    expect(respond).toHaveBeenCalledWith({ open: true });
    const other = vi.fn();
    env.listeners.message[0]({ action: 'requestToken' }, {}, other);
    expect(other).not.toHaveBeenCalled();
  });

  it('says it closed on pagehide and stops answering the check', () => {
    window.dispatchEvent(new Event('pagehide'));
    expect(env.chromeMock.runtime.sendMessage).toHaveBeenCalledWith({ action: PAGE_CLOSED });
    const respond = vi.fn();
    env.listeners.message[0]({ action: PAGE_OPEN_CHECK }, {}, respond);
    expect(respond).not.toHaveBeenCalled();
  });
});
