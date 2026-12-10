import type { Message } from 'discrub-core/types/discord-types';

const CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const MEDIA_FIELDS = ['attachments', 'embeds', 'message_snapshots', 'referenced_message'] as const;
type MediaMessage = Partial<Pick<Message, 'id' | 'channel_id' | 'attachments' | 'embeds'>> & {
  message_snapshots?: ReadonlyArray<{ message?: MediaMessage }>;
  referenced_message?: MediaMessage | null;
};
type RefreshOptions = { force?: boolean; before?: () => Promise<void> };
export type AttachmentDownloadResult = { success: boolean; data: Blob | null; status?: number };
type MessageResponse = { success: boolean; data: Message | null; status?: number };
interface RefresherOptions {
  fetchMessage: (channelId: string, messageId: string) => Promise<MessageResponse>;
  getScope?: () => Promise<string | null>;
  now?: () => number;
  onWarning?: (message: string) => void;
}
interface CachedRefresh {
  pending: boolean;
  failed: boolean;
  forced: boolean;
  until: number;
  promise: Promise<Message | null>;
}

function attachmentUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && CDN_HOSTS.has(url.hostname)
      && url.pathname.startsWith('/attachments/') ? url : null;
  } catch { return null; }
}

export function isExpiredAttachmentUrl(value: string, now = Date.now()): boolean {
  const url = attachmentUrl(value);
  if (!url) return false;
  const expiry = url.searchParams.get('ex');
  if (!expiry || !/^[0-9a-f]+$/i.test(expiry)) return true;
  return Number.parseInt(expiry, 16) * 1000 <= now + 60_000;
}

const urlsOf = (...values: Array<string | null | undefined>): string[] =>
  [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))];

function mediaPairs(message: MediaMessage | null | undefined, prefix = '', seen = new Set<MediaMessage>()): Array<{ key: string; urls: string[] }> {
  if (!message || seen.has(message)) return [];
  seen.add(message);
  const pairs: Array<{ key: string; urls: string[] }> = [];
  for (const [index, item] of (message.attachments || []).entries()) {
    pairs.push({ key: `${prefix}attachment:${item.id || index}`, urls: urlsOf(item.url, item.proxy_url) });
  }
  for (const [index, embed] of (message.embeds || []).entries()) {
    for (const kind of ['image', 'video', 'thumbnail'] as const) {
      const item = embed[kind];
      if (item) pairs.push({ key: `${prefix}embed:${index}:${kind}`, urls: urlsOf(item.url, item.proxy_url) });
    }
  }
  for (const [index, snapshot] of (message.message_snapshots || []).entries()) {
    pairs.push(...mediaPairs(snapshot.message, `${prefix}snapshot:${index}:`, seen));
  }
  if (message.referenced_message) {
    pairs.push(...mediaPairs(message.referenced_message,
      `${prefix}reference:${message.referenced_message.id || ''}:`, seen));
  }
  return pairs;
}

export function messageMediaNeedsRefresh(message: MediaMessage | undefined, now = Date.now()): boolean {
  return mediaPairs(message).some(pair => pair.urls.some(url => isExpiredAttachmentUrl(url, now)));
}

function identity(value: string): string {
  const attachment = attachmentUrl(value);
  if (attachment) return `attachment:${attachment.pathname.split('/').slice(2, 4).join('/')}`;
  try { const url = new URL(value); return url.origin + url.pathname; }
  catch { return value; }
}

export function messageMediaPatch(message: Message): Partial<Message> {
  return Object.fromEntries(MEDIA_FIELDS.filter(key => Object.prototype.hasOwnProperty.call(message, key))
    .map(key => [key, message[key]])) as Partial<Message>;
}

function mergeMedia<T extends MediaMessage>(original: T, fresh: MediaMessage): T {
  let result: MediaMessage = original;
  for (const key of MEDIA_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(fresh, key)) continue;
    let value: unknown = fresh[key];
    if (key === 'referenced_message' && original.referenced_message && fresh.referenced_message) {
      value = mergeMedia(original.referenced_message, fresh.referenced_message);
    }
    if (key === 'message_snapshots' && original.message_snapshots && fresh.message_snapshots) {
      value = fresh.message_snapshots.map((snapshot, index) => ({ ...snapshot,
        message: original.message_snapshots?.[index]?.message && snapshot.message
          ? mergeMedia(original.message_snapshots[index].message!, snapshot.message) : snapshot.message }));
    }
    if (JSON.stringify(value) === JSON.stringify(original[key])) continue;
    if (result === original) result = { ...original };
    Object.assign(result, { [key]: value });
  }
  return result as T;
}

/** Renew signed attachment links through the authenticated message API, never by altering signatures. */
export class AttachmentUrlRefresher {
  private readonly cache = new Map<string, CachedRefresh>();
  private scope: string | null | undefined;
  private readonly now: () => number;

  constructor(private readonly options: RefresherOptions) {
    this.now = options.now ?? Date.now;
  }

  private async matchesScope(scope: string | null | undefined): Promise<boolean> {
    if (!this.options.getScope) return true;
    const current = await this.options.getScope();
    return current === scope && this.scope === scope;
  }

  private async scopedResult(promise: Promise<Message | null>, scope: string | null | undefined): Promise<Message | null> {
    const result = await promise;
    return await this.matchesScope(scope) ? result : null;
  }

  private async freshMessage(message: Message, { force = false, before }: RefreshOptions = {}): Promise<Message | null> {
    const channelId = String(message.channel_id || '');
    const messageId = String(message.id || '');
    if (!/^\d{1,24}$/.test(channelId) || !/^\d{1,24}$/.test(messageId)) return null;
    if (before) await before();
    if (this.options.getScope) {
      const scope = await this.options.getScope();
      if (scope !== this.scope) { this.cache.clear(); this.scope = scope; }
      if (!scope) return null;
    }
    const requestScope = this.scope;
    const key = `${channelId}:${messageId}`;
    const previous = this.cache.get(key);
    if (previous && (previous.pending || (previous.until > this.now()
        && (!force || previous.failed || previous.forced)))) return this.scopedResult(previous.promise, requestScope);
    const entry: CachedRefresh = {
      pending: true, until: Infinity, failed: false, forced: force, promise: Promise.resolve(null),
    };
    entry.promise = Promise.resolve().then(async () => {
      try {
        if (!await this.matchesScope(requestScope)) {
          if (this.cache.get(key) === entry) this.cache.delete(key);
          return null;
        }
        const response = await this.options.fetchMessage(channelId, messageId);
        if (!await this.matchesScope(requestScope)) {
          if (this.cache.get(key) === entry) this.cache.delete(key);
          return null;
        }
        if (!response.success || !response.data || response.data.id !== messageId
            || (response.data.channel_id && response.data.channel_id !== channelId)) {
          entry.failed = true;
          entry.until = this.now() + 30_000;
          this.options.onWarning?.(`Could not refresh attachment links for message ${messageId} (HTTP ${response.status ?? 'network'})`);
          return null;
        }
        entry.until = this.now() + 300_000;
        return response.data;
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'name' in error
            && (error.name === 'AbortError' || error.name === 'CancelledError')) {
          if (this.cache.get(key) === entry) this.cache.delete(key);
          throw error;
        }
        entry.failed = true;
        entry.until = this.now() + 30_000;
        this.options.onWarning?.(`Could not refresh attachment links for message ${messageId} (network)`);
        return null;
      } finally { entry.pending = false; }
    });
    this.cache.set(key, entry);
    if (this.cache.size > 256) {
      for (const [oldKey, oldEntry] of this.cache) {
        if (oldKey !== key && !oldEntry.pending) { this.cache.delete(oldKey); break; }
      }
    }
    return this.scopedResult(entry.promise, requestScope);
  }

  async refreshMessage(message: Message, options: RefreshOptions = {}): Promise<Message> {
    if (!options.force && !messageMediaNeedsRefresh(message, this.now())) return message;
    const fresh = await this.freshMessage(message, options);
    return fresh ? mergeMedia(message, fresh) : message;
  }

  async refreshMessages(messages: readonly Message[], options: RefreshOptions = {}): Promise<Message[]> {
    if (!options.force && !messages.some(message => messageMediaNeedsRefresh(message, this.now()))) return [...messages];
    const scope = this.options.getScope ? await this.options.getScope() : undefined;
    if (this.options.getScope && !scope) return [...messages];
    const result: Message[] = [];
    for (const message of messages) {
      if (this.options.getScope && await this.options.getScope() !== scope) return [...messages];
      result.push(await this.refreshMessage(message, options));
    }
    if (this.options.getScope && await this.options.getScope() !== scope) return [...messages];
    return result;
  }

  private async candidates(values: Array<string | undefined>, message: Message, options: RefreshOptions = {}): Promise<string[]> {
    const original = urlsOf(...values);
    if (!original.some(url => attachmentUrl(url))) return original;
    if (!options.force && !original.some(url => isExpiredAttachmentUrl(url, this.now()))) return original;
    const fresh = await this.freshMessage(message, options);
    if (!fresh) return original;
    const oldPair = mediaPairs(message).find(pair => pair.urls.some(url =>
      original.some(oldUrl => identity(oldUrl) === identity(url))));
    if (!oldPair) return original;
    const newPair = mediaPairs(fresh).find(pair => pair.key === oldPair.key);
    if (!newPair || newPair.urls.length === 0) return original;
    if (oldPair.key.includes('embed:') && !oldPair.urls.some(url =>
      newPair.urls.some(newUrl => identity(url) === identity(newUrl)))) return original;
    // Preserve web-mode proxy preference, including its CORS behavior.
    const preferredHost = (() => { try { return new URL(original[0]).hostname; } catch { return ''; } })();
    return [...new Set(newPair.urls)].sort((a, b) =>
      Number(new URL(b).hostname === preferredHost) - Number(new URL(a).hostname === preferredHost));
  }

  async download(urls: Array<string | undefined>, message: Message,
    transport: (url: string) => Promise<AttachmentDownloadResult>, { before }: RefreshOptions = {},
  ): Promise<{ data: Blob | null; attempts: Array<{ attemptedUrl: string; result: AttachmentDownloadResult }> }> {
    const attempts: Array<{ attemptedUrl: string; result: AttachmentDownloadResult }> = [];
    let data: Blob | null = null;
    const attempt = async (list: string[]) => {
      for (const url of list) {
        if (attempts.some(row => row.attemptedUrl === url)) continue;
        if (before) await before();
        const result = await transport(url);
        attempts.push({ attemptedUrl: url, result });
        if (result.success && result.data) { data = result.data; return true; }
      }
      return false;
    };
    if (!await attempt(await this.candidates(urls, message, { before }))
        && attempts.some(row => row.result.status === 403 || row.result.status === 404)) {
      await attempt(await this.candidates(urls, message, { force: true, before }));
    }
    return { data, attempts };
  }
}
