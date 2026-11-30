import type { LayoutKey } from '@/layouts/types';
import type { AppSettings } from 'discrub-core/types/discrub-types';

/**
 * Types for app feature
 */

export interface AppTask {
  status: 'idle' | 'loading' | 'succeeded' | 'failed';
  message: string;
}


export type SidebarView = 'server' | 'package';

/**
 * The feed dialogs whose open state lives in the store (2.2.0 layouts,
 * foundation). Held here rather than in ServerView useState so a layout
 * swap that remounts the feed keeps an open dialog open.
 */
export type FeedDialog = 'filters' | 'export' | 'forumExport' | 'loadAll' | 'threadLoad' | 'analytics' | 'settings' | 'purge' | 'bulkExport';
export type FeedDialogs = Record<FeedDialog, boolean>;
/**
 * Why a running operation is holding, beyond the user's own pause (2.2.0
 * item 2). Rest breaks keep their end time in `restBreakUntil`; this covers
 * the two retry holds so every layout can name the state, the wait and the
 * attempt. Cleared on resume, on success and on resetTask. Never persisted.
 */
export type OperationHold =
  /** `stops` (2.2.11): the same request is being tried again, and the run stops, not pauses, if it stays unanswered. */
  | { kind: 'retryWait'; until: number; attempt: number; max: number; answer: string; stops?: boolean }
  | { kind: 'retryExhausted'; answer: string; loaded: number }
  /** 2.2.2: Discord answered 429 and the request waits until `until` before it goes again. */
  | { kind: 'discordWait'; until: number }
  /** 2.2.11: the browser is offline and the request in hand waits for it to come back, then goes again. */
  | { kind: 'connectionWait' }
  /** 2.2.5: a workspace page write hit the browser's storage quota; the run is paused at `loaded`. */
  | { kind: 'storageFull'; loaded: number };

export interface FeedScrollAnchor {
  /** `<conversation id>:<thread tab id or main>`. */
  key: string;
  messageId: string;
}
export const closedFeedDialogs: FeedDialogs = {
  filters: false, export: false, forumExport: false, loadAll: false, threadLoad: false, analytics: false, settings: false, purge: false, bulkExport: false,
};

export interface AppState {
  discrubPaused: boolean;
  discrubCancelled: boolean;
  /**
   * #254 — set by the rate-limit storm hook when discrub-core gives up on
   * a request; the current operation was cancelled for that reason.
   * MainLayout turns it into the completion toast and clears it.
   */
  rateLimitStopped?: boolean;
  /**
   * Set by the network-failure streak hook when discrub-core saw several
   * thrown fetches in a row while the browser was online: Discord (or its
   * edge) is refusing this account's requests. The operation was cancelled
   * for that reason; MainLayout turns it into the completion toast.
   */
  requestsRefusedStopped?: boolean;
  /**
   * Wall-clock ms at which the current automatic rest break ends
   * (`useRestBreaks`). Null when the pause, if any, is the user's own.
   */
  restBreakUntil?: number | null;
  isMinimized: boolean;
  focusedView: boolean;
  /** Mobile-only (< md): Ko-fi feed shown as a temporary overlay. Never persisted. */
  kofiOverlayOpen: boolean;
  sidebarView: SidebarView;
  /**
   * Open state of the feed dialogs. Never persisted. Optional like the
   * other transient flags so hand built test states stay valid; the
   * selectors and reducers treat a missing record as all closed.
   */
  dialogs?: FeedDialogs;
  /**
   * First visible message of the feed the last time it unmounted, keyed by
   * conversation and tab, so a layout swap or a Focus toggle that remounts
   * the feed lands back on the same message. Transient, never persisted.
   */
  feedScrollAnchor?: FeedScrollAnchor | null;
  operationHold?: OperationHold | null;
  /**
   * Live preview from the Appearance menu (2.2.0). Never persisted. While either
   * is set the shell renders inert and operation thunks refuse to start, so a
   * preview of a locked layout or theme is look-only whatever the DOM says.
   */
  preview?: AppPreview;
  task: AppTask;
  settings: AppSettings | null;
  /**
   * #124 — set once by loadSettings when an existing install has no saved
   * language and the browser prefers a supported non-English one. MainLayout
   * turns it into a one-time toast offering the switch, then clears it.
   */
  suggestedLanguage?: string | null;
}

export interface AppPreview { layout: LayoutKey | null; theme: string | null }
export const noPreview: AppPreview = { layout: null, theme: null };

export const initialAppState: AppState = {
  discrubPaused: false,
  discrubCancelled: false,
  rateLimitStopped: false,
  requestsRefusedStopped: false,
  restBreakUntil: null,
  isMinimized: false,
  focusedView: false,
  kofiOverlayOpen: false,
  sidebarView: 'server',
  dialogs: { ...closedFeedDialogs },
  feedScrollAnchor: null,
  operationHold: null,
  preview: noPreview,
  task: {
    status: 'idle',
    message: '',
  },
  settings: null,
  suggestedLanguage: null,
};
