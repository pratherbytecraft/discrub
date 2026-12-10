import type { Message } from 'discrub-core/types/discord-types';
import { QueryStringParam } from 'discrub-core/discord-enum';
import { getDiscordService } from './discordService';
import { patchRows } from './workspaceStore';
import { addStatusEntry } from '@features/status/statusSlice';
import { AttachmentUrlRefresher, messageMediaPatch } from './attachmentUrlRefresh';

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

/** Update media metadata only; leave message text, selection and conversation cursors intact. */
export async function refreshWorkspaceMessageMedia(messages: readonly Message[], source: { wid?: string | null; cid?: string | null }): Promise<Message[]> {
  const refreshed = await getAttachmentUrlRefresher().refreshMessages(messages);
  const changed = refreshed.filter((message, index) => message !== messages[index]);
  if (changed.length > 0 && source.wid && source.cid) {
    try {
      await patchRows(source.wid, source.cid,
        changed.map(message => ({ id: message.id, patch: messageMediaPatch(message) })));
    } catch {
      const store = await readStore();
      store.dispatch(addStatusEntry({ level: 'warning', message: 'Refreshed attachment links, but could not save the updated media metadata.' }));
    }
  }
  return refreshed;
}
