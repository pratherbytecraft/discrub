import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

const refreshAttachmentUrls = vi.fn();
let token: string | null = 'token';
vi.mock('discrub-core/discord-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('discrub-core/discord-service')>()),
  DiscordService: class { refreshAttachmentUrls = refreshAttachmentUrls; },
}));
vi.mock('@services/discordService', () => ({ getDiscordService: () => ({ refreshAttachmentUrls }) }));
vi.mock('@/app/store', () => ({ store: { getState: () => ({ auth: { token } }) } }));

import { fileLinkToShow, refreshFileLinks, requestFileLinks, resetFileLinks, resolveFileLink } from './fileLinkService';
import { InlineAttachments } from '@components/message/inlineRenderers';
import type { Attachment } from 'discrub-core/types/discord-types';

const NOW = new Date('2026-12-16T12:00:00Z').getTime();
const DAY = 86_400_000;
const link = (id: number, atMs: number) =>
  `https://media.discordapp.net/attachments/1/${id}/a.png?ex=${Math.floor(atMs / 1000).toString(16)}&hm=x`;
const old = (id: number) => link(id, NOW - DAY);
const answerAll = (_token: string, urls: string[]) => Promise.resolve({
  success: true,
  data: { refreshed_urls: urls.map((original) => ({ original, refreshed: link(Number(original.split('/')[5]), Date.now() + DAY) })) },
});
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });

describe('fileLinkService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resetFileLinks();
    token = 'token';
    refreshAttachmentUrls.mockReset().mockImplementation(answerAll);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('asks for 50 links a call at most, each link once', async () => {
    const urls = Array.from({ length: 120 }, (_, i) => old(i));
    await refreshFileLinks([...urls, ...urls]);
    expect(refreshAttachmentUrls.mock.calls.map(([, batch]) => batch.length)).toEqual([50, 50, 20]);
    expect(resolveFileLink(old(7))).toBe(link(7, NOW + DAY));
  });

  it('goes back to the stored link once the fresh one expires too', async () => {
    await refreshFileLinks([old(1)]);
    vi.setSystemTime(NOW + 2 * DAY);
    expect(resolveFileLink(old(1))).toBe(old(1));
    expect(fileLinkToShow(old(1))).toBeUndefined();
  });

  it.each([
    ['a refusal', () => Promise.resolve({ success: false, status: 403 })],
    ['a thrown error', () => Promise.reject(new Error('x'))],
    ['an answer without the link', () => Promise.resolve({ success: true, data: { refreshed_urls: [] } })],
  ])('keeps the stored link after %s', async (_name, answer) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    refreshAttachmentUrls.mockImplementation(answer);
    await refreshFileLinks([old(1)]);
    expect(resolveFileLink(old(1))).toBe(old(1));
    expect(fileLinkToShow(old(1))).toBe(old(1));
  });

  it('asks Discord nothing while signed out', async () => {
    token = null;
    await refreshFileLinks([old(1)]);
    expect(refreshAttachmentUrls).not.toHaveBeenCalled();
    expect(fileLinkToShow(old(1))).toBe(old(1));
  });

  it('sends links shown together in one call and skips the ones scrolled past', async () => {
    requestFileLinks([old(1), link(9, NOW + DAY)]);
    requestFileLinks([old(1), old(2)]);
    requestFileLinks([old(3)])();
    await settle();
    expect(refreshAttachmentUrls).toHaveBeenCalledTimes(1);
    expect(refreshAttachmentUrls).toHaveBeenCalledWith('token', [old(1), old(2)]);
  });

  it('draws an old picture from its fresh link and never asks for the expired one', async () => {
    const picture = { id: '1', filename: 'a.png', url: old(1), proxy_url: old(1), size: 1 } as Attachment;
    const { container } = render(<InlineAttachments attachments={[picture]} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBeNull();
    await settle();
    expect(container.querySelector('img')?.getAttribute('src')).toBe(link(1, NOW + DAY + 0));
  });

  it('draws a working link straight away without asking', async () => {
    const url = link(1, NOW + DAY);
    const { container } = render(<InlineAttachments attachments={[{ id: '1', filename: 'a.png', url, proxy_url: url, size: 1 } as Attachment]} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(url);
    await settle();
    expect(refreshAttachmentUrls).not.toHaveBeenCalled();
  });
});
