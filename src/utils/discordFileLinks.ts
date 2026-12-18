/**
 * Reading Discord file links (2.2.13). Discord signs every attachment link
 * and puts its expiry in `ex`, as hex seconds. After that the link answers
 * 404 until Discord signs it again.
 */
import type { Embed } from 'discrub-core/types/discord-types';

const FILE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const FILE_PATH = /^\/(ephemeral-)?attachments\//;

const parse = (url: string | undefined): URL | null => {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return FILE_HOSTS.has(parsed.hostname) && FILE_PATH.test(parsed.pathname) ? parsed : null;
  } catch {
    return null;
  }
};

/** A file posted on Discord, the only kind of link that expires. */
export const isDiscordFileLink = (url: string | undefined): boolean => parse(url) !== null;

/** When the link stops working in epoch ms, or null when it does not say. */
export const fileLinkExpiry = (url: string | undefined): number | null => {
  const ex = parse(url)?.searchParams.get('ex');
  if (!ex || !/^[0-9a-f]+$/i.test(ex)) return null;
  return parseInt(ex, 16) * 1000;
};

/** True for a Discord file link whose own expiry has passed. */
export const isExpiredFileLink = (url: string | undefined): boolean => {
  const expiry = fileLinkExpiry(url);
  return expiry !== null && expiry <= Date.now();
};

/**
 * True when a download should not start on this link: it has expired, does
 * so within `marginMs`, or was never signed (older data packages).
 */
export const needsFreshFileLink = (url: string | undefined, marginMs: number): boolean => {
  if (!isDiscordFileLink(url)) return false;
  const expiry = fileLinkExpiry(url);
  return expiry === null || expiry <= Date.now() + marginMs;
};

/** The link with more query parameters. A signed link already has a query. */
export const withQuery = (url: string, query: string): string =>
  `${url}${url.includes('?') ? (/[?&]$/.test(url) ? '' : '&') : '?'}${query}`;

/** Every link an embed is drawn from, as the feed and the embed window pick them. */
export const embedFileLinks = (embed: Embed): Array<string | undefined> =>
  [embed.thumbnail, embed.image, embed.video].map((media) => media?.proxy_url || media?.url);
