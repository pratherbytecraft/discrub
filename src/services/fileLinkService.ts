/**
 * Fresh links for Discord files (2.2.13).
 *
 * Saved messages, data packages and long exports hold file links that have
 * expired. Discord signs them again on request, a batch at a time. The fresh
 * links live here for the session; stored messages keep the links they came
 * with, which are also the keys an export finds its files by.
 */
import { ATTACHMENT_REFRESH_LIMIT } from 'discrub-core/discord-service';
import { getDiscordService } from '@services/discordService';
import { isExpiredFileLink } from '@/utils/discordFileLinks';

/** Links kept at once. The oldest go first. */
const MAX_KEPT = 4000;
/** A link Discord would not refresh is not asked about again for this long. */
const REFUSED_FOR_MS = 10 * 60_000;
/** Rows that mount together are asked about together. */
const COLLECT_MS = 150;

interface KeptLink { fresh: string | null; at: number }

const kept = new Map<string, KeptLink>();
const listeners = new Set<() => void>();
/** Links on screen waiting to be asked about, with how many places show each. */
const waiting = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;

const keep = (original: string, fresh: string | null) => {
  kept.delete(original);
  kept.set(original, { fresh, at: Date.now() });
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
};

// Lazy for the same reason as discordService: store, slices, services, store.
const readToken = async (): Promise<string | null> => (await import('@/app/store')).store.getState().auth.token;

/** The fresh copy of a link when there is a working one, else the link itself. */
export const resolveFileLink = (url: string): string => {
  const fresh = kept.get(url)?.fresh;
  return fresh && !isExpiredFileLink(fresh) ? fresh : url;
};

/** Ask Discord to sign these links again. Never throws; a link it leaves out keeps its old address. */
export const refreshFileLinks = async (urls: string[]): Promise<void> => {
  const unique = [...new Set(urls)];
  for (let i = 0; i < unique.length; i += ATTACHMENT_REFRESH_LIMIT) {
    const batch = unique.slice(i, i + ATTACHMENT_REFRESH_LIMIT);
    const fresh = new Map<string, string>();
    try {
      const token = await readToken();
      if (token) {
        const { success, data } = await getDiscordService().refreshAttachmentUrls(token, batch);
        if (success) {
          data?.refreshed_urls?.forEach(({ original, refreshed }) => {
            if (refreshed) fresh.set(original, refreshed);
          });
        }
      }
    } catch (error) {
      console.warn('[fileLinkService] Could not refresh file links', error);
    }
    batch.forEach((url) => keep(url, fresh.get(url) ?? null));
  }
  listeners.forEach((listener) => listener());
};

/**
 * The address to draw a file from. Undefined while a fresh link is on its
 * way, so the browser does not ask for a file that will answer 404.
 */
export const fileLinkToShow = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const link = resolveFileLink(url);
  if (!isExpiredFileLink(link)) return link;
  const entry = kept.get(url);
  return entry && entry.fresh === null && Date.now() - entry.at < REFUSED_FOR_MS ? url : undefined;
};

const send = async () => {
  timer = null;
  if (sending) return;
  sending = true;
  try {
    while (waiting.size > 0) {
      const batch = [...waiting.keys()].slice(0, ATTACHMENT_REFRESH_LIMIT);
      batch.forEach((url) => waiting.delete(url));
      await refreshFileLinks(batch.filter((url) => fileLinkToShow(url) === undefined));
    }
  } finally {
    sending = false;
  }
};

/**
 * Something on screen shows these links. The expired ones are refreshed soon;
 * the returned release drops any not sent yet, so rows scrolled past cost
 * nothing.
 */
export const requestFileLinks = (urls: string[]): (() => void) => {
  const mine = [...new Set(urls)].filter((url) => fileLinkToShow(url) === undefined);
  if (mine.length === 0) return () => {};
  mine.forEach((url) => waiting.set(url, (waiting.get(url) ?? 0) + 1));
  if (!timer && !sending) timer = setTimeout(() => void send(), COLLECT_MS);
  return () => {
    mine.forEach((url) => {
      const count = waiting.get(url);
      if (count === undefined) return;
      if (count > 1) waiting.set(url, count - 1);
      else waiting.delete(url);
    });
  };
};

export const subscribeFileLinks = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Test hook. */
export const resetFileLinks = () => {
  kept.clear();
  waiting.clear();
  if (timer) clearTimeout(timer);
  timer = null;
  sending = false;
};
