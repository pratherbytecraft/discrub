/**
 * Fresh links for Discord files (2.2.13).
 *
 * Saved messages, data packages and long exports hold file links that have
 * expired. Discord signs them again on request, a batch at a time. The fresh
 * links live here for the session; stored messages keep the links they came
 * with, which are also the keys an export finds its files by.
 */
import { ATTACHMENT_REFRESH_LIMIT, DiscordService } from 'discrub-core/discord-service';
import { getDiscordService } from '@services/discordService';
import { isExpiredFileLink } from '@/utils/discordFileLinks';
import { isBrowserOnline } from '@/utils/operationLoopUtils';

/** Links kept at once. The oldest go first. */
const MAX_KEPT = 4000;
/** A link Discord would not refresh is not asked about again for this long. */
const REFUSED_FOR_MS = 10 * 60_000;
/** The waits Discrub asks people for after the same two answers (rateLimit.message, requestsRefused.message). */
const RATE_LIMIT_REST_MS = 10 * 60_000;
const NO_ANSWER_REST_MS = 60 * 60_000;
/** Rows that mount together are asked about together. */
const COLLECT_MS = 150;

interface KeptLink { fresh: string | null; at: number }

const kept = new Map<string, KeptLink>();
const listeners = new Set<() => void>();
/** Links on screen waiting to be asked about, with how many places show each. */
const waiting = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;
/** No calls for links on screen before this time, after Discord turned one down. */
let restUntil = 0;
/** The sign in Discord refused. A new one starts over. */
let refusedToken: string | null = null;
let screenService: DiscordService | null = null;

/**
 * Links on screen go through a service of their own. The shared one stops the
 * running job when Discord refuses a call, and a picture scrolled past must
 * not end a Purge. The call gate and the 429 cooldown cover every service,
 * so a call Discord rate limits is not tried again: each try would make the
 * running job wait once more.
 */
const getScreenService = () =>
  (screenService ??= new DiscordService(undefined, { autoDelay: false, rateLimit: { maxConsecutive: 1 } }));

const keep = (original: string, fresh: string | null) => {
  kept.delete(original);
  kept.set(original, { fresh, at: Date.now() });
  while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
};

// Lazy for the same reason as discordService: store, slices, services, store.
const readState = async () => (await import('@/app/store')).store.getState();
const readToken = async (): Promise<string | null> => (await readState()).auth.token;

/** The fresh copy of a link when there is a working one, else the link itself. */
export const resolveFileLink = (url: string): string => {
  const fresh = kept.get(url)?.fresh;
  return fresh && !isExpiredFileLink(fresh) ? fresh : url;
};

type RefreshAnswer = Awaited<ReturnType<DiscordService['refreshAttachmentUrls']>>;

/** One call. Never throws; a link Discord leaves out keeps its old address. */
const refreshBatch = async (service: DiscordService, token: string | null, batch: string[]): Promise<RefreshAnswer | null> => {
  const fresh = new Map<string, string>();
  let answer: RefreshAnswer | null = null;
  try {
    if (token) {
      answer = await service.refreshAttachmentUrls(token, batch);
      if (answer.success) {
        answer.data?.refreshed_urls?.forEach(({ original, refreshed }) => {
          if (refreshed) fresh.set(original, refreshed);
        });
      }
    }
  } catch (error) {
    console.warn('[fileLinkService] Could not refresh file links', error);
  }
  batch.forEach((url) => keep(url, fresh.get(url) ?? null));
  return answer;
};

const tellListeners = () => listeners.forEach((listener) => listener());

/** Ask Discord to sign these links again, for an export. Never throws. */
export const refreshFileLinks = async (urls: string[]): Promise<void> => {
  const unique = [...new Set(urls)];
  for (let i = 0; i < unique.length; i += ATTACHMENT_REFRESH_LIMIT) {
    await refreshBatch(getDiscordService(), await readToken(), unique.slice(i, i + ATTACHMENT_REFRESH_LIMIT));
  }
  tellListeners();
};

/** The same for links on screen, which leave Discord alone for a while after it turns a call down. */
const refreshScreenLinks = async (batch: string[]): Promise<void> => {
  const token = await readToken();
  if (Date.now() < restUntil || (token !== null && token === refusedToken)) {
    batch.forEach((url) => keep(url, null));
  } else {
    const answer = await refreshBatch(getScreenService(), token, batch);
    if (answer && !answer.success) {
      if (answer.status === 401 || answer.status === 403) refusedToken = token;
      else if (answer.status === 429) restUntil = Date.now() + Math.max(RATE_LIMIT_REST_MS, (answer.retryAfter ?? 0) * 1000);
      // A cancel ends the retries early, so that one failure says nothing about Discord.
      else if (answer.status === undefined && isBrowserOnline() && !(await readState()).app.discrubCancelled) restUntil = Date.now() + NO_ANSWER_REST_MS;
    }
  }
  tellListeners();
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
      const due = batch.filter((url) => fileLinkToShow(url) === undefined);
      if (due.length > 0) await refreshScreenLinks(due);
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
  restUntil = 0;
  refusedToken = null;
  screenService = null;
};
