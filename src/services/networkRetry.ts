import { setNetworkRetry, setNetworkRetryListener, startSleepWatch, type NetworkRetryEvent } from 'discrub-core/discord-service';
import type { store as appStore } from '@/app/store';
import { addStatusEntry } from '@features/status/statusSlice';
import { selectDiscrubCancelled, selectDiscrubPaused, setOperationHold } from '@features/app/appSlice';
import { selectIsOperationRunning } from '@features/app/operationSelectors';
import { isBrowserOnline } from '@/utils/operationLoopUtils';
import { t } from '@/i18n';

type Store = Pick<typeof appStore, 'dispatch' | 'getState'>;

/**
 * 2.2.11: wire discrub-core's retry of a request that got no answer into
 * the app. Core waits 10 s, then 30 s, and tries the same request again;
 * the third try without an answer reaches `onNetworkFailureStreak`, which
 * stops the run as before.
 *
 * - Offline, or after Stop, there is no retry: the pause and Resume path
 *   (withTransientRetry) and the old three-in-a-row count apply unchanged.
 * - Stop ends a wait at once. Pause holds the retry until Resume.
 * - Each wait is on screen as the retry hold, and Retry now ends it early.
 * - A machine sleep clears the count, with one log line while a run is going.
 *
 * Returns a function that takes all of it out again.
 */
export const installNetworkRetry = (store: Store, options: { sleepWatch?: boolean } = {}): (() => void) => {
  // The until of the retry hold this module put up, so only that one is cleared or skipped.
  let ownHoldUntil: number | null = null;

  const clearOwnHold = () => {
    if (ownHoldUntil === null) return;
    const hold = store.getState().app.operationHold ?? null;
    if (hold?.kind === 'retryWait' && hold.until === ownHoldUntil) store.dispatch(setOperationHold(null));
    ownHoldUntil = null;
  };

  // Calls sent together (a Server open sends four) lose their answers
  // together. One line and one hold stand for all of them.
  const SAME_MOMENT_MS = 2000;
  let lastRetry = { attempt: 0, at: 0 };
  let lastRecoveredAt = 0;

  const onEvent = (event: NetworkRetryEvent) => {
    if (event.type === 'retry') {
      const now = Date.now();
      if (event.attempt === lastRetry.attempt && now - lastRetry.at < SAME_MOMENT_MS) return;
      lastRetry = { attempt: event.attempt, at: now };
      store.dispatch(addStatusEntry({ level: 'warning', message: t('networkRetry.retrying', { count: event.waitSecs }) }));
      const current = store.getState().app.operationHold ?? null;
      // A hold that is not ours and not a wait on Discord stays as it is.
      if (current && current.kind !== 'discordWait' && !(current.kind === 'retryWait' && current.until === ownHoldUntil)) return;
      ownHoldUntil = Date.now() + event.waitSecs * 1000;
      store.dispatch(setOperationHold({ kind: 'retryWait', until: ownHoldUntil, attempt: event.attempt, max: 2, answer: t('status.msg.answerNone'), stops: true }));
      return;
    }
    if (event.type === 'recovered') {
      clearOwnHold();
      lastRetry = { attempt: 0, at: 0 };
      const now = Date.now();
      if (now - lastRecoveredAt < SAME_MOMENT_MS) return;
      lastRecoveredAt = now;
      store.dispatch(addStatusEntry({ level: 'info', message: t('networkRetry.recovered') }));
      return;
    }
    if (event.type === 'failed') {
      clearOwnHold();
      lastRetry = { attempt: 0, at: 0 };
      return;
    }
    // Sleep. Core ends the wait and tries again at once with a fresh count, and
    // sends no `recovered` for it, so the hold comes down here.
    clearOwnHold();
    lastRetry = { attempt: 0, at: 0 };
    // Said only while a run is going, where the gap needs explaining.
    if (!selectIsOperationRunning(store.getState())) return;
    const minutes = Math.max(1, Math.round(event.gapMs / 60_000));
    store.dispatch(addStatusEntry({ level: 'info', message: t('networkRetry.slept', { count: minutes }) }));
  };

  setNetworkRetryListener(onEvent);
  setNetworkRetry({
    shouldRetry: () => isBrowserOnline() && !selectDiscrubCancelled(store.getState()),
    gate: () => {
      const state = store.getState();
      if (selectDiscrubCancelled(state)) return 'abort';
      if (selectDiscrubPaused(state)) return 'hold';
      // Retry now cleared the hold this module put up.
      if (ownHoldUntil !== null && (state.app.operationHold ?? null) === null) {
        ownHoldUntil = null;
        return 'skip';
      }
      return 'go';
    },
  });
  const stopWatch = options.sleepWatch === false ? () => {} : startSleepWatch();

  return () => {
    stopWatch();
    setNetworkRetryListener();
    setNetworkRetry({ shouldRetry: undefined, gate: undefined });
  };
};
