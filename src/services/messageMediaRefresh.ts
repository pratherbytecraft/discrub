import type { Message } from 'discrub-core/types/discord-types';
import { QueryStringParam } from 'discrub-core/discord-enum';
import { getDiscordService } from './discordService';
import { updateRows } from './workspaceStore';
import { addStatusEntry } from '@features/status/statusSlice';
import { AttachmentUrlRefresher, mergeRefreshedAttachmentUrls } from './attachmentUrlRefresh';

let refresher: AttachmentUrlRefresher | undefined;
const readStore = () => import('@/app/store').then(module => module.store);

export function getAttachmentUrlRefresher(): AttachmentUrlRefresher {
  return refresher ??= new AttachmentUrlRefresher({
    getScope: async () => (await readStore()).getState().auth.token,
    fetchMessage: async (channelId, messageId) => {
      const token = (await readStore()).getState().auth.token;
      if (!token) return { success: false, data: null, status: 401 };
      // Use the existing client's pacing, retry and rate-limit handling.
      const response = await getDiscordService().fetchMessageData(token, messageId, channelId, QueryStringParam.AROUND);
      const message = response.data?.find(item => item.id === messageId) ?? null;
      return { success: response.success && message !== null, data: message,
        status: response.success && !message ? 404 : response.status };
    },
    onWarning: message => {
      void readStore().then(store => store.dispatch(addStatusEntry({ level: 'warning', message })));
    },
  });
}

export async function refreshWorkspaceMessageMedia(
  messages: readonly Message[],
  source: { wid: string; cid: string },
  signal: AbortSignal,
): Promise<Message[]> {
  if (signal.aborted) return [];
  const refreshed = await getAttachmentUrlRefresher().refreshMessages(messages, {
    before: async () => signal.throwIfAborted(),
  });
  if (signal.aborted) return [];
  const changed = new Map<string, Message>();
  refreshed.forEach((message, index) => {
    if (message !== messages[index]) changed.set(message.id, message);
  });
  if (changed.size === 0) return [];
  try {
    await updateRows(source.wid, source.cid, changed.keys(), (current) => {
      const renewed = changed.get(current.id);
      return !signal.aborted && renewed ? mergeRefreshedAttachmentUrls(current, renewed) : current;
    });
  } catch {
    if (!signal.aborted) {
      const store = await readStore();
      store.dispatch(addStatusEntry({ level: 'warning', message: 'Refreshed attachment links, but could not save the updated media metadata.' }));
    }
  }
  return signal.aborted ? [] : [...changed.values()];
}
