/**
 * Expired Discord file links in an export (2.2.13): refreshed a batch at a
 * time just before the files download, and looked up by their stored link.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from 'discrub-core/types/discord-types';
import { MediaDownloadService } from './mediaDownloadService';
import { createMockMessage } from '@/test/fixtures';
import type { StreamingZipService } from './streamingZipService';

vi.mock('@services/discordService', () => ({ getDiscordService: vi.fn() }));
vi.mock('@/extension/messaging', () => ({ isExtensionMode: vi.fn(() => true) }));

const NOW = new Date('2026-12-16T12:00:00Z').getTime();
const HOUR = 3_600_000;
const link = (id: number, atMs: number, host = 'cdn.discordapp.com') =>
  `https://${host}/attachments/1/${id}/a.png?ex=${Math.floor(atMs / 1000).toString(16)}&hm=x`;
const isGood = (url: string) => parseInt(new URL(url).searchParams.get('ex') ?? '0', 16) * 1000 > Date.now();

describe('expired links in an export', () => {
  let fresh: Map<string, string>;
  let refresh: ReturnType<typeof vi.fn>;
  let transport: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.fn>;
  const zip = { addFile: vi.fn(async (_b: Blob, path: string) => path) } as unknown as StreamingZipService;

  const run = async (messages: Partial<Message>[]) => {
    const service = new MediaDownloadService(transport, warn, { refresh, resolve: (url) => fresh.get(url) ?? url });
    await service.downloadMediaOnly(messages.map((m) => ({ ...createMockMessage(), ...m }) as Message), 'dm', zip, vi.fn());
    return service.getMaps().mediaMap;
  };
  const withFile = (url: string, proxy_url = url) =>
    ({ attachments: [{ id: url, filename: 'a.png', url, proxy_url }] }) as unknown as Partial<Message>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fresh = new Map();
    warn = vi.fn();
    refresh = vi.fn(async (urls: string[]) => {
      urls.forEach((url) => fresh.set(url, link(Number(url.split('/')[5]), Date.now() + HOUR)));
    });
    transport = vi.fn(async (url: string) => (isGood(url)
      ? { success: true, data: new Blob(['x'], { type: 'image/png' }), status: 200 }
      : { success: false, data: null, status: 404 }));
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('refreshes 50 at a time and files each download under its stored link', async () => {
    const urls = Array.from({ length: 60 }, (_, i) => link(i, NOW - HOUR));
    const map = await run(urls.map((url) => withFile(url)));
    expect(refresh.mock.calls.map(([batch]) => batch.length)).toEqual([50, 10]);
    expect(Object.keys(map)).toEqual(urls);
    expect(transport).toHaveBeenCalledTimes(60);
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves working links and pictures from other sites alone', async () => {
    await run([withFile(link(1, NOW + HOUR)), withFile('https://a.com/b.png')]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes again when a fresh link runs out before its file is reached', async () => {
    transport.mockImplementation(async (url: string) => {
      const good = isGood(url);
      vi.setSystemTime(Date.now() + 2 * HOUR); // a very slow file
      return good ? { success: true, data: new Blob(['x']), status: 200 } : { success: false, data: null, status: 404 };
    });
    const map = await run([withFile(link(1, NOW - HOUR)), withFile(link(2, NOW - HOUR))]);
    expect(Object.keys(map)).toHaveLength(2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('covers a forwarded message and an embed picture hosted by Discord', async () => {
    const map = await run([{
      message_snapshots: [{ message: withFile(link(1, NOW - HOUR)) }],
      embeds: [{ image: { url: link(2, NOW - HOUR) } }],
    } as unknown as Partial<Message>]);
    expect(Object.keys(map)).toHaveLength(2);
  });

  it('gives a link that looked good but was turned down one fresh copy', async () => {
    const url = link(1, NOW + HOUR);
    transport.mockImplementation(async (tried: string) => (tried === url
      ? { success: false, data: null, status: 404 }
      : { success: true, data: new Blob(['x']), status: 200 }));
    fresh.clear();
    refresh.mockImplementation(async () => { fresh.set(url, link(1, NOW + 2 * HOUR)); });
    expect(Object.keys(await run([withFile(url)]))).toEqual([url]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('asks once per link when Discord refuses, then warns as before', async () => {
    refresh.mockImplementation(async () => {});
    const urls = [1, 2, 3].map((id) => link(id, NOW - HOUR));
    const map = await run(urls.map((url) => withFile(url)));
    expect(map).toEqual({});
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[0][0]).toContain('direct 404');
  });

  it('does not ask again for a deleted file whose fresh link also fails', async () => {
    transport.mockResolvedValue({ success: false, data: null, status: 404 });
    const proxy = link(1, NOW - HOUR, 'media.discordapp.net');
    await run([withFile(link(1, NOW - HOUR), proxy)]);
    expect(refresh).toHaveBeenCalledTimes(2); // once for each address
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
