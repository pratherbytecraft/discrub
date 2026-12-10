import { describe, it, expect, vi } from 'vitest';
import type { Message } from 'discrub-core/types/discord-types';
import { createMockMessage } from '@/test/fixtures';
import { ensureTestDefaultWorkspace } from '@/test/workspaceDefault';
import { LEGACY_DEFAULT_WORKSPACE_ID } from '@features/workspace/workspaceTypes';
import { AttachmentUrlRefresher, isExpiredAttachmentUrl, messageMediaNeedsRefresh, mergeRefreshedAttachmentUrls } from './attachmentUrlRefresh';
import { getAttachmentUrlRefresher, refreshWorkspaceMessageMedia } from './messageMediaRefresh';
import { deleteWorkspaceDatabase, getMessages, updateRows, writePage } from './workspaceStore';

const NOW = Date.UTC(2026, 10, 29, 8);
const CHANNEL = '222222222222222222';
const ID = '111111111111111111';
const ATTACHMENT = '333333333333333333';
const signed = (seconds: number, signature = 'old', host = 'cdn.discordapp.com', attachment = ATTACHMENT) =>
  `https://${host}/attachments/${CHANNEL}/${attachment}/image.jpg?ex=${Math.floor(seconds).toString(16)}&is=123&hm=${signature}`;
const oldUrl = signed(NOW / 1000 - 100);
const oldProxy = signed(NOW / 1000 - 100, 'old', 'media.discordapp.net');
const newUrl = signed(NOW / 1000 + 3600, 'renewed');
const newProxy = signed(NOW / 1000 + 3600, 'renewed', 'media.discordapp.net');

function message(url = oldUrl, proxy = oldProxy): Message {
  return { ...createMockMessage(), id: ID, channel_id: CHANNEL, content: 'keep this text',
    attachments: [{ id: ATTACHMENT, filename: 'image.jpg', size: 5, url, proxy_url: proxy }], embeds: [] } as Message;
}

function setup(data = message(newUrl, newProxy)) {
  const fetchMessage = vi.fn().mockResolvedValue({ success: true, data, status: 200 });
  const onWarning = vi.fn();
  const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => NOW, onWarning });
  return { refresher, fetchMessage, onWarning };
}

describe('signed attachment URL refresh', () => {
  it('recognizes expired and unsigned attachments without treating avatars or unrelated hosts as attachments', () => {
    expect(isExpiredAttachmentUrl(oldUrl, NOW)).toBe(true);
    expect(isExpiredAttachmentUrl(newUrl, NOW)).toBe(false);
    expect(isExpiredAttachmentUrl(`https://cdn.discordapp.com/attachments/${CHANNEL}/${ATTACHMENT}/image.jpg`, NOW)).toBe(true);
    expect(isExpiredAttachmentUrl('https://cdn.discordapp.com/avatars/1/a.png', NOW)).toBe(false);
    expect(isExpiredAttachmentUrl('https://cdn.discordapp.com.evil.test/attachments/1/2/x?ex=0', NOW)).toBe(false);
    expect(isExpiredAttachmentUrl('https://example.test/x?ex=0', NOW)).toBe(false);
  });

  it('updates media without changing cached text, pinned state or the original object', async () => {
    const old = { ...message(), pinned: true };
    const fresh = { ...message(newUrl, newProxy), content: 'different remote text', pinned: false };
    const { refresher, fetchMessage } = setup(fresh);
    const result = await refresher.refreshMessage(old);
    expect(result.attachments[0].url).toBe(newUrl);
    expect(result.content).toBe('keep this text');
    expect(result.pinned).toBe(true);
    expect(old.attachments[0].url).toBe(oldUrl);
    expect(fetchMessage).toHaveBeenCalledWith(CHANNEL, ID);
  });

  it('preserves saved attachments and nested message content omitted from the refreshed response', async () => {
    const otherId = '444444444444444444';
    const savedAttachment = message().attachments[0];
    const removed = { ...savedAttachment, id: otherId, url: signed(NOW / 1000 - 100, 'old', 'cdn.discordapp.com', otherId), proxy_url: '' };
    const saved = {
      ...message(),
      attachments: [{ ...savedAttachment, description: 'saved description' }, removed],
      embeds: [{ description: 'saved embed', image: { url: oldProxy } }],
      message_snapshots: [{ message: { content: 'saved forward', attachments: [savedAttachment] } }],
      referenced_message: { ...message(), content: 'saved reply' },
    };
    const fresh = { ...message(newUrl, newProxy), message_snapshots: [], referenced_message: null };
    const { refresher } = setup(fresh);
    const result = await refresher.refreshMessage(saved);
    expect(result.attachments).toEqual([
      { ...saved.attachments[0], url: newUrl, proxy_url: newProxy },
      removed,
    ]);
    expect(result.embeds).toEqual([{ description: 'saved embed', image: { url: newProxy } }]);
    expect(result.message_snapshots?.[0].message?.content).toBe('saved forward');
    expect(result.message_snapshots?.[0].message?.attachments?.[0].url).toBe(newUrl);
    expect(result.referenced_message?.content).toBe('saved reply');
  });

  it('keeps an attachment URL that has already been refreshed with a later expiry', () => {
    const later = signed(NOW / 1000 + 7200, 'later');
    const saved = message(later, newProxy);
    expect(mergeRefreshedAttachmentUrls(saved, message(newUrl, newProxy))).toBe(saved);
  });

  it('merges refreshed URLs into the latest saved message after a concurrent edit', async () => {
    await deleteWorkspaceDatabase();
    await ensureTestDefaultWorkspace();
    const wid = LEGACY_DEFAULT_WORKSPACE_ID;
    const original = message();
    await writePage(wid, CHANNEL, [original], { kind: 'channel', guildId: null, name: 'saved' });
    let resolveRefresh!: (messages: Message[]) => void;
    const pending = new Promise<Message[]>((resolve) => { resolveRefresh = resolve; });
    const refresh = vi.spyOn(getAttachmentUrlRefresher(), 'refreshMessages').mockReturnValue(pending);
    try {
      const operation = refreshWorkspaceMessageMedia([original], { wid, cid: CHANNEL }, new AbortController().signal);
      const otherId = '444444444444444444';
      const added = {
        ...original.attachments[0],
        id: otherId,
        url: signed(NOW / 1000 + 3600, 'new', 'cdn.discordapp.com', otherId),
        proxy_url: '',
      };
      await updateRows(wid, CHANNEL, [ID], (current) => ({
        ...current, content: 'edited after refresh started', attachments: [...current.attachments, added],
      }));
      resolveRefresh([message(newUrl, newProxy)]);
      await operation;
      const [saved] = await getMessages(wid, CHANNEL, [ID]);
      expect(saved?.content).toBe('edited after refresh started');
      expect(saved?.attachments).toEqual([{ ...original.attachments[0], url: newUrl, proxy_url: newProxy }, added]);
    } finally {
      refresh.mockRestore();
      await deleteWorkspaceDatabase();
    }
  });

  it('does not fetch metadata for URLs that are still valid', async () => {
    const { refresher, fetchMessage } = setup();
    const fresh = message(newUrl, newProxy);
    expect(await refresher.refreshMessage(fresh)).toBe(fresh);
    expect(fetchMessage).not.toHaveBeenCalled();
  });

  it('renews before download and preserves the old media-map key outside the transport', async () => {
    const { refresher, fetchMessage } = setup();
    const blob = new Blob(['image']);
    const transport = vi.fn().mockResolvedValue({ success: true, data: blob, status: 200 });
    const old = message();
    const result = await refresher.download([oldUrl, oldProxy], old, transport);
    expect(result.data).toBe(blob);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(newUrl);
    expect(old.attachments[0].url).toBe(oldUrl);
    expect(fetchMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps proxy-first ordering for the web application', async () => {
    const { refresher } = setup();
    const transport = vi.fn().mockResolvedValue({ success: true, data: new Blob(['image']) });
    await refresher.download([oldProxy, oldUrl], message(), transport);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(newProxy);
  });

  it('uses a still-valid saved proxy when a refreshed embed returns only a direct URL', async () => {
    const savedDirect = signed(NOW / 1000 + 30);
    const savedProxy = signed(NOW / 1000 + 3600, 'saved', 'media.discordapp.net');
    const saved = {
      ...message(),
      attachments: [],
      embeds: [{ image: { url: savedDirect, proxy_url: savedProxy } }],
    };
    const refreshed = { ...saved, embeds: [{ image: { url: newUrl } }] };
    const { refresher, fetchMessage } = setup(refreshed);
    const blob = new Blob(['image']);
    const transport = vi.fn(async (url: string) => url === savedProxy
      ? { success: true, data: blob }
      : { success: false, data: null });

    const result = await refresher.download([savedProxy, savedDirect], saved, transport);

    expect(result.data).toBe(blob);
    expect(transport.mock.calls.map(([url]) => url)).toEqual([savedProxy]);
    expect(fetchMessage).toHaveBeenCalledTimes(1);
  });

  it('skips the expired saved URLs when a renewed candidate is available', async () => {
    const { refresher } = setup(message(newUrl, ''));
    const transport = vi.fn(async (_url: string) => ({ success: false, data: null, status: 415 }));

    const result = await refresher.download([oldProxy, oldUrl], message(), transport);

    expect(result.data).toBeNull();
    expect(transport.mock.calls.map(([url]) => url)).toEqual([newUrl]);
  });

  it.each([403, 404])('revalidates apparently valid links once after HTTP %s', async status => {
    const apparentlyValid = signed(NOW / 1000 + 3600, 'revoked');
    const apparentlyValidProxy = signed(NOW / 1000 + 3600, 'revoked', 'media.discordapp.net');
    const { refresher, fetchMessage } = setup();
    const blob = new Blob(['image']);
    const transport = vi.fn(async (url: string) => url === newUrl
      ? { success: true, data: blob, status: 200 } : { success: false, data: null, status });
    const result = await refresher.download([apparentlyValid, apparentlyValidProxy],
      message(apparentlyValid, apparentlyValidProxy), transport);
    expect(result.data).toBe(blob);
    expect(transport.mock.calls.map(([url]) => url)).toEqual([apparentlyValid, apparentlyValidProxy, newUrl]);
    expect(fetchMessage).toHaveBeenCalledTimes(1);
  });

  it('shares concurrent refreshes for multiple attachments on the same message', async () => {
    const { refresher, fetchMessage } = setup();
    const results = await Promise.all(Array.from({ length: 22 }, () => refresher.refreshMessage(message())));
    expect(results.every(item => item.attachments[0].url === newUrl)).toBe(true);
    expect(fetchMessage).toHaveBeenCalledTimes(1);
  });

  it('does not hammer the API when a message is deleted or inaccessible', async () => {
    const fetchMessage = vi.fn().mockResolvedValue({ success: false, data: null, status: 404 });
    const onWarning = vi.fn();
    const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => NOW, onWarning });
    const transport = vi.fn().mockResolvedValue({ success: false, data: null, status: 404 });
    for (let index = 0; index < 22; index++) {
      await refresher.download([oldUrl, oldProxy], message(), transport);
    }
    expect(fetchMessage).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledTimes(1);
  });

  it('retries failed metadata requests after the cooldown instead of permanently caching failure', async () => {
    let now = NOW;
    const fetchMessage = vi.fn().mockResolvedValueOnce({ success: false, data: null, status: 404 })
      .mockResolvedValue({ success: true, data: message(newUrl, newProxy), status: 200 });
    const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => now });
    const old = message();
    expect(await refresher.refreshMessage(old)).toBe(old);
    now += 31000;
    expect((await refresher.refreshMessage(old)).attachments[0].url).toBe(newUrl);
    expect(fetchMessage).toHaveBeenCalledTimes(2);
  });

  it('does not replace one message with a response for a different message', async () => {
    const { refresher } = setup({ ...message(newUrl, newProxy), id: '999999999999999999' });
    const old = message();
    expect(await refresher.refreshMessage(old)).toBe(old);
  });

  it('renews forwarded snapshot attachments using the outer message identity', async () => {
    const old = { ...message(), attachments: [], message_snapshots: [{ message: { attachments: message().attachments, embeds: [] } }] } as Message;
    const fresh = { ...message(), attachments: [], message_snapshots: [{ message: { attachments: message(newUrl, newProxy).attachments, embeds: [] } }] } as Message;
    const { refresher, fetchMessage } = setup(fresh);
    const transport = vi.fn().mockResolvedValue({ success: true, data: new Blob(['image']) });
    expect(messageMediaNeedsRefresh(old, NOW)).toBe(true);
    await refresher.download([oldUrl, oldProxy], old, transport);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(newUrl);
    expect(fetchMessage).toHaveBeenCalledWith(CHANNEL, ID);
  });

  it('does not turn a media rate limit into repeated metadata requests', async () => {
    const { refresher, fetchMessage } = setup();
    const transport = vi.fn().mockResolvedValue({ success: false, data: null, status: 429 });
    await refresher.download([newUrl, newProxy], message(newUrl, newProxy), transport);
    expect(fetchMessage).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('propagates cancellation before metadata requests and downloads', async () => {
    const { refresher, fetchMessage } = setup();
    const transport = vi.fn();
    const cancellation = new Error('cancelled');
    const before = vi.fn().mockRejectedValue(cancellation);
    await expect(refresher.download([oldUrl], message(), transport, { before })).rejects.toBe(cancellation);
    expect(fetchMessage).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(['AbortError', 'CancelledError'])('propagates a cancelled metadata request (%s)', async name => {
    const aborted = new DOMException('cancelled', name);
    const refresher = new AttachmentUrlRefresher({ fetchMessage: vi.fn().mockRejectedValue(aborted), now: () => NOW });
    await expect(refresher.refreshMessage(message())).rejects.toBe(aborted);
  });

  it('clears refresh results when authentication changes or the user signs out', async () => {
    let scope: string | null = 'first account';
    const fetchMessage = vi.fn().mockResolvedValue({ success: true, data: message(newUrl, newProxy), status: 200 });
    const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => NOW, getScope: async () => scope });
    await refresher.refreshMessage(message());
    scope = 'second account';
    await refresher.refreshMessage(message());
    expect(fetchMessage).toHaveBeenCalledTimes(2);
    scope = null;
    const old = message();
    expect(await refresher.refreshMessage(old)).toBe(old);
    expect(fetchMessage).toHaveBeenCalledTimes(2);
  });

  it('discards metadata that arrives after the account changes', async () => {
    let scope: string | null = 'first account';
    let resolve!: (value: { success: boolean; data: Message }) => void;
    const fetchMessage = vi.fn(() => new Promise<{ success: boolean; data: Message }>(done => { resolve = done; }));
    const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => NOW, getScope: async () => scope });
    const original = message();
    const pending = refresher.refreshMessage(original);
    await vi.waitFor(() => expect(fetchMessage).toHaveBeenCalledTimes(1));
    scope = null;
    resolve({ success: true, data: message(newUrl, newProxy) });
    expect(await pending).toBe(original);
    scope = 'first account';
    fetchMessage.mockResolvedValue({ success: true, data: message(newUrl, newProxy) });
    expect((await refresher.refreshMessage(original)).attachments[0].url).toBe(newUrl);
    expect(fetchMessage).toHaveBeenCalledTimes(2);
  });

  it('does not evict another account\'s pending refresh when an old request aborts', async () => {
    let scope = 'first account';
    let rejectFirst!: (reason: unknown) => void;
    let resolveSecond!: (value: { success: boolean; data: Message }) => void;
    const fetchMessage = vi.fn()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockImplementationOnce(() => new Promise(done => { resolveSecond = done; }))
      .mockResolvedValue({ success: true, data: message(newUrl, newProxy) });
    const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => NOW, getScope: async () => scope });
    const first = refresher.refreshMessage(message()).catch(error => error);
    await vi.waitFor(() => expect(fetchMessage).toHaveBeenCalledTimes(1));
    scope = 'second account';
    const second = refresher.refreshMessage(message());
    await vi.waitFor(() => expect(fetchMessage).toHaveBeenCalledTimes(2));
    const aborted = new DOMException('cancelled', 'AbortError');
    rejectFirst(aborted);
    expect(await first).toBe(aborted);
    const third = refresher.refreshMessage(message());
    resolveSecond({ success: true, data: message(newUrl, newProxy) });
    await Promise.all([second, third]);
    expect(fetchMessage).toHaveBeenCalledTimes(2);
  });

  it('stops a batch when the account changes without mixing accounts in its result', async () => {
    let scope = 'first account';
    const originals = [message(), { ...message(), id: '999999999999999999' }];
    const fetchMessage = vi.fn(async () => {
      scope = 'second account';
      return { success: true, data: message(newUrl, newProxy) };
    });
    const refresher = new AttachmentUrlRefresher({ fetchMessage, now: () => NOW, getScope: async () => scope });
    const result = await refresher.refreshMessages(originals);
    expect(result[0]).toBe(originals[0]);
    expect(result[1]).toBe(originals[1]);
    expect(fetchMessage).toHaveBeenCalledTimes(1);
  });
});
