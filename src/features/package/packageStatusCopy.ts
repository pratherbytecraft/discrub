import type { DeleteResult } from './packageSlice';
import { t } from '@/i18n';

/**
 * User-facing copy for package status surfaces. Centralized so the
 * banner shown after a delete and the matching status-log entry stay
 * in lockstep, and so the rehydration completion line in two places
 * (inline pill + status log) reads with the same tone (#161).
 *
 * Style rules baked in here:
 *   - Suppress zero-count buckets entirely. The banner used to read
 *     "Deleted 1, already gone 0, forbidden 0, failed 0." which exposed
 *     implementation buckets users don't think in.
 *   - Avoid HTTP / dev jargon. "forbidden" → "no permission" / "no
 *     access". Status codes never appear in copy users read.
 *   - Lead with the success quantity, mention exceptions only when
 *     they happened.
 */

const messages = (n: number): string => t('package.messages', { count: n });

/**
 * Format a `DeleteResult` as a single user-facing sentence (or two)
 * suitable for both the result banner in `PackageMessageTable` and the
 * matching status-log entry emitted from the delete thunk.
 *
 * Examples:
 *   { deleted: 5, alreadyGone: 0, forbidden: 0, failed: 0 }
 *     → "Deleted 5 messages."
 *   { deleted: 5, alreadyGone: 2, forbidden: 1, failed: 0 }
 *     → "Deleted 5 messages. 2 were already gone on Discord. 1 couldn't be deleted (no permission)."
 *   { deleted: 0, alreadyGone: 0, forbidden: 0, failed: 3 }
 *     → "Couldn't delete any messages. 3 had errors."
 *   cancelled: true → trailing " (cancelled)"
 */
export function formatDeleteSummary(result: DeleteResult): string {
  const parts: string[] = [];

  if (result.deleted > 0) {
    parts.push(t('packageCopy.deleted', { messages: messages(result.deleted) }));
  } else if (
    result.alreadyGone === 0 &&
    result.forbidden === 0 &&
    result.failed === 0
  ) {
    // Defensive fallback. The thunk rejects before reaching this state
    // so it shouldn't render in practice, but keeps the formatter total.
    parts.push(t('packageCopy.noneDeleted'));
  } else if (result.alreadyGone > 0 && result.forbidden === 0 && result.failed === 0) {
    // #271: every message was already gone before this run. Say that
    // plainly instead of "Couldn't delete" followed by the reason.
    let sentence = t('packageCopy.allGone', { count: result.alreadyGone, messages: messages(result.alreadyGone) });
    if (result.cancelled) sentence += t('packageCopy.cancelledSuffix');
    return sentence;
  } else {
    parts.push(t('packageCopy.couldNotDelete'));
  }

  if (result.alreadyGone > 0) {
    parts.push(
      t('packageCopy.alreadyGone', { count: result.alreadyGone, messages: messages(result.alreadyGone) }),
    );
  }
  if (result.forbidden > 0) {
    parts.push(
      t('packageCopy.forbidden', { messages: messages(result.forbidden) }),
    );
  }
  if (result.failed > 0) {
    parts.push(
      t('packageCopy.failed', { count: result.failed, messages: messages(result.failed) }),
    );
  }

  let sentence = parts.join(' ');
  if (result.cancelled) sentence += t('packageCopy.cancelledSuffix');
  return sentence;
}

/**
 * #271: the tooltip behind a remaining-count chip. `gone` is the part of
 * `deleted` that Discrub never actually removed (the message was already
 * gone when it was tried), so the "deleted via Discrub" figure excludes it.
 */
export function formatProvenanceTooltip(total: number, deleted: number, gone: number): string {
  const viaDiscrub = Math.max(deleted - gone, 0);
  if (gone > 0) {
    return t('package.inPackageDeletedGone', {
      total: total.toLocaleString(),
      deleted: viaDiscrub.toLocaleString(),
      gone: gone.toLocaleString(),
    });
  }
  return t('package.inPackageDeleted', { total: total.toLocaleString(), deleted: deleted.toLocaleString() });
}

/**
 * #271: the status-log level and Alert severity for a delete summary.
 * Errors and a run that removed nothing (every answer 404) both warrant
 * a warning; a run that deleted something is a success even if a few
 * were already gone.
 */
export function deleteSummaryLevel(result: DeleteResult): 'success' | 'warning' {
  if (result.failed > 0 || result.forbidden > 0) return 'warning';
  if (result.deleted === 0 && result.alreadyGone > 0) return 'warning';
  return 'success';
}

/**
 * Compact inline summary for the rehydration-done pill in
 * `PackageMessageTable`. Suppresses zero buckets, never mentions
 * "forbidden" or "deleted" as nouns (those words have a different
 * meaning in the package-delete context).
 *
 * Examples:
 *   { enriched: 50, unavailable: 0, noAccess: 0 }
 *     → "50 messages"
 *   { enriched: 50, unavailable: 3, noAccess: 0 }
 *     → "50 messages, 3 unavailable"
 *   { enriched: 50, unavailable: 3, noAccess: 1 }
 *     → "50 messages, 3 unavailable, 1 no access"
 *
 * Returns just the count summary — callers prepend the surrounding
 * "Rich data loaded today —" / channel name etc.
 */
export function formatRehydrateInlineSummary(opts: {
  enriched: number;
  unavailable: number;
  noAccess: number;
}): string {
  const parts: string[] = [messages(opts.enriched)];
  if (opts.unavailable > 0) parts.push(t('packageCopy.unavailable', { count: opts.unavailable.toLocaleString() }));
  if (opts.noAccess > 0) parts.push(t('packageCopy.noAccess', { count: opts.noAccess.toLocaleString() }));
  return parts.join(', ');
}

/**
 * Sentence form of the rehydration completion summary, for the
 * status-log entry emitted at end-of-run. Includes the channel label
 * so users can scan a long log and identify which channel each
 * completion belongs to.
 *
 * Examples:
 *   { channelLabel: 'general', enriched: 50, unavailable: 0, noAccess: 0 }
 *     → 'Rich data loaded for "general": 50 messages.'
 *   { channelLabel: 'general', enriched: 50, unavailable: 3, noAccess: 1, cancelled: true }
 *     → 'Rich data loaded for "general": 50 messages, 3 unavailable, 1 no access. (cancelled)'
 */
export function formatRehydrateLogSummary(opts: {
  channelLabel: string;
  enriched: number;
  unavailable: number;
  noAccess: number;
  cancelled?: boolean;
}): string {
  const summary = formatRehydrateInlineSummary({
    enriched: opts.enriched,
    unavailable: opts.unavailable,
    noAccess: opts.noAccess,
  });
  let sentence = t('packageCopy.richDataLoaded', { channel: opts.channelLabel, summary });
  if (opts.cancelled) sentence += t('packageCopy.cancelledSuffix');
  return sentence;
}

/** Messages one search request covers, and how far the search reaches (`runSearchPreflight`). */
const REHYDRATE_SEARCH_PAGE = 25;
const REHYDRATE_SEARCH_REACH = 5000;
/**
 * Of the user's own messages, how many one read around a message brings in
 * once the search has run out. A read returns 50 messages of the whole
 * conversation and about half of them are new ground, so it is the target
 * plus the user's share of 25. In a DM between two people that is about 13.
 * Anywhere else the share is not known; 4 is what a one in eight share gives
 * and what the 2.2.11 VM pass measured (12,546 own messages in a Channel of
 * 100,000).
 */
const REHYDRATE_OWN_PER_READ_DM = 13;
const REHYDRATE_OWN_PER_READ_SHARED = 4;
/** discrub-core starts requests at least this far apart (500 ms gap, up to 150 ms more). */
const REHYDRATE_GATE_SECS = 0.575;
/** A usual round trip to Discord. */
const REHYDRATE_ROUND_TRIP_SECS = 0.3;

/**
 * Requests a rich data load of `totalMessages` needs when every message is
 * still on Discord: one search per 25 messages up to 5,000, then one read
 * per 13 in a DM between two people (`oneToOne`) and one per 4 anywhere
 * else. A message that is gone costs a request of its own, so a channel
 * with many deleted messages takes more than this.
 */
export function rehydrateRequestCount(totalMessages: number, oneToOne = false): number {
  if (totalMessages <= 0) return 0;
  const searched = Math.min(totalMessages, REHYDRATE_SEARCH_REACH);
  const perRead = oneToOne ? REHYDRATE_OWN_PER_READ_DM : REHYDRATE_OWN_PER_READ_SHARED;
  return Math.ceil(searched / REHYDRATE_SEARCH_PAGE) + Math.ceil((totalMessages - searched) / perRead);
}

/**
 * Compact ETA shown on the rehydrate button label, e.g.
 *   `"~5 min"`, `"~1h 30m"`, `"~25s"`.
 *
 * 2.2.11: requests times the time one request takes. A request takes the
 * Search Delay (in seconds, plus half the random extra) and a round trip,
 * and never less than the gap discrub-core keeps between requests. Before
 * this it was message count times the delay read as milliseconds.
 *
 * Switches to `~Xh Ym` past the hour mark.
 */
export function formatRehydrateEta(
  totalMessages: number,
  searchDelaySecs: number,
  delayModifierSecs = 0,
  oneToOne = false,
): string {
  if (totalMessages <= 0) return '<1s';
  const perRequest = Math.max(REHYDRATE_GATE_SECS, Math.max(0, searchDelaySecs) + Math.max(0, delayModifierSecs) / 2 + REHYDRATE_ROUND_TRIP_SECS);
  const totalSec = rehydrateRequestCount(totalMessages, oneToOne) * perRequest;
  if (totalSec < 60) return `~${Math.max(1, Math.round(totalSec))}s`;
  if (totalSec < 3600) {
    const mins = Math.round(totalSec / 60);
    return `~${mins} min`;
  }
  const hours = Math.floor(totalSec / 3600);
  const minsRemainder = Math.round((totalSec % 3600) / 60);
  if (minsRemainder === 0) return `~${hours}h`;
  if (minsRemainder === 60) return `~${hours + 1}h`;
  return `~${hours}h ${minsRemainder}m`;
}

/**
 * The line on hover of the rehydrate button: message count, request
 * count and the headline ETA, plus what makes a run take longer.
 */
export function formatRehydrateEtaBreakdown(
  totalMessages: number,
  searchDelaySecs: number,
  delayModifierSecs = 0,
  oneToOne = false,
): string {
  if (totalMessages <= 0) return t('packageCopy.noMessagesToRehydrate');
  const eta = formatRehydrateEta(totalMessages, searchDelaySecs, delayModifierSecs, oneToOne);
  return t('packageCopy.etaBreakdown', { messages: messages(totalMessages), count: rehydrateRequestCount(totalMessages, oneToOne), eta });
}
