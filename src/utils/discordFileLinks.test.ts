import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileLinkExpiry, isDiscordFileLink, isExpiredFileLink, needsFreshFileLink, withQuery } from './discordFileLinks';

const NOW = new Date('2026-12-16T12:00:00Z').getTime();
const signed = (atMs: number, host = 'cdn.discordapp.com') =>
  `https://${host}/attachments/1/2/a.png?ex=${Math.floor(atMs / 1000).toString(16)}&is=1&hm=x&`;

describe('discordFileLinks', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('knows a Discord file from an avatar, an external picture and a look alike host', () => {
    expect(isDiscordFileLink(signed(NOW))).toBe(true);
    expect(isDiscordFileLink(signed(NOW, 'media.discordapp.net'))).toBe(true);
    expect(isDiscordFileLink('https://cdn.discordapp.com/avatars/1/a.png')).toBe(false);
    expect(isDiscordFileLink('https://images-ext-1.discordapp.net/external/x/https/a.com/b.png')).toBe(false);
    expect(isDiscordFileLink('https://cdn.discordapp.com.example.com/attachments/1/2/a.png')).toBe(false);
    expect(isDiscordFileLink(undefined)).toBe(false);
  });

  it('reads the expiry out of the link', () => {
    expect(fileLinkExpiry(signed(NOW + 60_000))).toBe(NOW + 60_000);
    expect(fileLinkExpiry('https://cdn.discordapp.com/attachments/1/2/a.png')).toBeNull();
    expect(fileLinkExpiry('https://cdn.discordapp.com/attachments/1/2/a.png?ex=zz')).toBeNull();
  });

  it('calls a link expired only when it says so, and due inside the margin or unsigned', () => {
    const unsigned = 'https://cdn.discordapp.com/attachments/1/2/a.png';
    expect(isExpiredFileLink(signed(NOW - 1000))).toBe(true);
    expect(isExpiredFileLink(signed(NOW + 1000))).toBe(false);
    expect(isExpiredFileLink(unsigned)).toBe(false);
    expect(needsFreshFileLink(signed(NOW + 60_000), 120_000)).toBe(true);
    expect(needsFreshFileLink(signed(NOW + 180_000), 120_000)).toBe(false);
    expect(needsFreshFileLink(unsigned, 0)).toBe(true);
    expect(needsFreshFileLink('https://a.com/b.png', 0)).toBe(false);
  });

  it('adds a query without breaking a signed link', () => {
    expect(withQuery('https://a.com/b.png', 'w=1')).toBe('https://a.com/b.png?w=1');
    expect(withQuery('https://a.com/b.png?ex=1', 'w=1')).toBe('https://a.com/b.png?ex=1&w=1');
    expect(withQuery('https://a.com/b.png?ex=1&', 'w=1')).toBe('https://a.com/b.png?ex=1&w=1');
  });
});
