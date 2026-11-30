import { describe, it, expect } from 'vitest';
import {
  formatDeleteSummary,
  formatRehydrateEta,
  formatRehydrateEtaBreakdown,
  rehydrateRequestCount,
  formatRehydrateInlineSummary,
  formatRehydrateLogSummary,
  deleteSummaryLevel,
  formatProvenanceTooltip,
} from './packageStatusCopy';
import type { DeleteResult } from './packageSlice';

const baseDeleteResult: DeleteResult = {
  deleted: 0,
  alreadyGone: 0,
  forbidden: 0,
  failed: 0,
  cancelled: false,
  deletedIds: [],
  alreadyGoneIds: [],
};

describe('formatDeleteSummary', () => {
  it('reports a clean success with only the deleted count', () => {
    expect(formatDeleteSummary({ ...baseDeleteResult, deleted: 5 })).toBe(
      'Deleted 5 messages.',
    );
  });

  it('uses singular "message" when exactly one was deleted', () => {
    expect(formatDeleteSummary({ ...baseDeleteResult, deleted: 1 })).toBe(
      'Deleted 1 message.',
    );
  });

  it('appends an "already gone" sentence only when alreadyGone > 0', () => {
    expect(
      formatDeleteSummary({ ...baseDeleteResult, deleted: 5, alreadyGone: 2 }),
    ).toBe('Deleted 5 messages. 2 messages were already gone on Discord.');
  });

  it('uses singular "was" for an alreadyGone count of one', () => {
    expect(
      formatDeleteSummary({ ...baseDeleteResult, deleted: 5, alreadyGone: 1 }),
    ).toBe('Deleted 5 messages. 1 message was already gone on Discord.');
  });

  it('replaces HTTP "forbidden" jargon with plain language', () => {
    expect(
      formatDeleteSummary({ ...baseDeleteResult, deleted: 5, forbidden: 1 }),
    ).toBe(
      "Deleted 5 messages. 1 message couldn't be deleted (no permission).",
    );
  });

  it('phrases failures naturally with singular vs plural error noun', () => {
    expect(
      formatDeleteSummary({ ...baseDeleteResult, deleted: 5, failed: 1 }),
    ).toBe('Deleted 5 messages. 1 message had an error.');
    expect(
      formatDeleteSummary({ ...baseDeleteResult, deleted: 5, failed: 3 }),
    ).toBe('Deleted 5 messages. 3 messages had errors.');
  });

  it('combines all non-zero buckets into one readable sentence', () => {
    expect(
      formatDeleteSummary({
        ...baseDeleteResult,
        deleted: 8,
        alreadyGone: 2,
        forbidden: 1,
        failed: 3,
      }),
    ).toBe(
      "Deleted 8 messages. 2 messages were already gone on Discord. 1 message couldn't be deleted (no permission). 3 messages had errors.",
    );
  });

  it('suppresses every zero bucket — the screenshot regression', () => {
    // The exact case from the user's 2026-05-03 screenshot. Banner used
    // to read "Deleted 1, already gone 0, forbidden 0, failed 0." which
    // is what filed Backlog #161 in the first place.
    expect(formatDeleteSummary({ ...baseDeleteResult, deleted: 1 })).toBe(
      'Deleted 1 message.',
    );
  });

  it('leads with failure language when nothing was successfully deleted', () => {
    expect(
      formatDeleteSummary({
        ...baseDeleteResult,
        deleted: 0,
        forbidden: 2,
        failed: 1,
      }),
    ).toBe(
      "Couldn't delete any messages. 2 messages couldn't be deleted (no permission). 1 message had an error.",
    );
  });

  it('appends "(cancelled)" when the run was cancelled', () => {
    expect(
      formatDeleteSummary({
        ...baseDeleteResult,
        deleted: 5,
        cancelled: true,
      }),
    ).toBe('Deleted 5 messages. (cancelled)');
  });

  it('handles a cancelled run that touched nothing', () => {
    expect(
      formatDeleteSummary({ ...baseDeleteResult, cancelled: true }),
    ).toBe('No messages were deleted. (cancelled)');
  });

  it('formats large counts with locale-aware thousands separators', () => {
    expect(
      formatDeleteSummary({ ...baseDeleteResult, deleted: 12345 }),
    ).toBe('Deleted 12,345 messages.');
  });
});

describe('formatRehydrateInlineSummary', () => {
  it('returns just the count when no exceptions exist', () => {
    expect(
      formatRehydrateInlineSummary({ enriched: 50, unavailable: 0, noAccess: 0 }),
    ).toBe('50 messages');
  });

  it('uses singular when exactly one message was loaded', () => {
    expect(
      formatRehydrateInlineSummary({ enriched: 1, unavailable: 0, noAccess: 0 }),
    ).toBe('1 message');
  });

  it('appends "unavailable" only when there are any', () => {
    expect(
      formatRehydrateInlineSummary({ enriched: 50, unavailable: 3, noAccess: 0 }),
    ).toBe('50 messages, 3 unavailable');
  });

  it('appends "no access" only when there are any', () => {
    expect(
      formatRehydrateInlineSummary({ enriched: 50, unavailable: 0, noAccess: 1 }),
    ).toBe('50 messages, 1 no access');
  });

  it('combines all three when all buckets have content', () => {
    expect(
      formatRehydrateInlineSummary({ enriched: 50, unavailable: 3, noAccess: 1 }),
    ).toBe('50 messages, 3 unavailable, 1 no access');
  });
});

describe('formatRehydrateLogSummary', () => {
  it('quotes the channel label and uses sentence form', () => {
    expect(
      formatRehydrateLogSummary({
        channelLabel: 'general',
        enriched: 50,
        unavailable: 0,
        noAccess: 0,
      }),
    ).toBe('Rich data loaded for "general": 50 messages.');
  });

  it('appends "(cancelled)" outside the period', () => {
    expect(
      formatRehydrateLogSummary({
        channelLabel: 'general',
        enriched: 50,
        unavailable: 3,
        noAccess: 1,
        cancelled: true,
      }),
    ).toBe(
      'Rich data loaded for "general": 50 messages, 3 unavailable, 1 no access. (cancelled)',
    );
  });
});

describe('rehydrateRequestCount (2.2.11)', () => {
  it('is one search per 25 messages up to 5,000, then one read per 4 of the user\'s messages', () => {
    expect(rehydrateRequestCount(0)).toBe(0);
    expect(rehydrateRequestCount(1)).toBe(1);
    expect(rehydrateRequestCount(25)).toBe(1);
    expect(rehydrateRequestCount(26)).toBe(2);
    expect(rehydrateRequestCount(1800)).toBe(72);
    expect(rehydrateRequestCount(5000)).toBe(200);
    expect(rehydrateRequestCount(5004)).toBe(201);
    expect(rehydrateRequestCount(5050)).toBe(213);
    expect(rehydrateRequestCount(30000)).toBe(6450);
  });

  it('matches the pace of the 2.2.11 VM pass past the search limit', () => {
    // 12,546 own messages in a Channel of 100,000: 888 reads brought in 3,562, about 4 a read.
    // The count before this said 351 requests and "~3 min"; the run was on pace for about 20.
    expect(rehydrateRequestCount(12546)).toBe(2087);
    expect(formatRehydrateEta(12546, 0)).toBe('~20 min');
  });

  it('a DM between two people brings in about 13 a read', () => {
    expect(rehydrateRequestCount(5000, true)).toBe(200);
    expect(rehydrateRequestCount(5013, true)).toBe(201);
    expect(rehydrateRequestCount(30000, true)).toBe(2124);
    expect(formatRehydrateEta(12546, 0, 0, true)).toBe('~7 min');
  });

  it('the kind of conversation changes nothing under the search limit', () => {
    for (const n of [1, 25, 1800, 5000]) {
      expect(rehydrateRequestCount(n, true)).toBe(rehydrateRequestCount(n));
    }
  });
});

describe('formatRehydrateEta (2.2.11: requests times the time one takes, delays in seconds)', () => {
  it('returns "<1s" for an empty channel', () => {
    expect(formatRehydrateEta(0, 1)).toBe('<1s');
  });

  it('at a Search Delay of 0 the gap between requests sets the pace', () => {
    // The 2.2.10 VM pass: 1,800 messages took about 40 s and the button read "~1s".
    expect(formatRehydrateEta(1800, 0)).toBe('~41s');
    expect(formatRehydrateEta(10, 0)).toBe('~1s');
  });

  it('at the default delays (1 s, up to 0.5 s extra) 1,800 messages read about two minutes, not 30', () => {
    // 72 requests of 1 + 0.25 + 0.3 s.
    expect(formatRehydrateEta(1800, 1, 0.5)).toBe('~2 min');
  });

  it('a slower Search Delay reads longer', () => {
    // 72 requests of 5.3 s = 382 s.
    expect(formatRehydrateEta(1800, 5)).toBe('~6 min');
  });

  it('switches to hours past one hour', () => {
    // 1,000 requests of 5.3 s = 5,300 s.
    expect(formatRehydrateEta(8200, 5)).toBe('~1h 28m');
    // 6,450 requests of 5.3 s = 34,185 s = 9h 29.75m.
    expect(formatRehydrateEta(30000, 5)).toBe('~9h 30m');
  });

  it('never reads "60m" beside the hours', () => {
    for (let n = 5000; n < 12000; n += 10) {
      expect(formatRehydrateEta(n, 5)).not.toMatch(/ 60m$/);
    }
  });

  it('a bad delay counts as none', () => {
    expect(formatRehydrateEta(1800, -3, -1)).toBe('~41s');
  });
});

describe('formatRehydrateEtaBreakdown (2.2.11)', () => {
  it('returns a no-op message when there are zero messages', () => {
    expect(formatRehydrateEtaBreakdown(0, 1)).toBe('No messages to rehydrate.');
  });

  it('gives the message count, the request count and the headline estimate', () => {
    const out = formatRehydrateEtaBreakdown(1800, 1, 0.5);
    expect(out).toContain('1,800 messages');
    expect(out).toContain('about 72 requests');
    expect(out).toContain('expected ~2 min');
    expect(out).toContain('can take longer');
  });

  it('uses the singular for one message and one request', () => {
    const out = formatRehydrateEtaBreakdown(1, 1);
    expect(out).toContain('1 message ');
    expect(out).toContain('about 1 request ');
  });

  it('counts a DM between two people at its own rate', () => {
    const out = formatRehydrateEtaBreakdown(30000, 0, 0, true);
    expect(out).toContain('about 2,124 requests');
    expect(out).toContain('expected ~20 min');
  });

  it('localizes large counts with thousands separators', () => {
    const out = formatRehydrateEtaBreakdown(123456, 1);
    expect(out).toContain('123,456 messages');
    expect(out).toContain('about 29,814 requests');
  });
});

describe('deleteSummaryLevel (#271)', () => {
  it('warns on errors and on runs that deleted nothing because everything was gone', () => {
    expect(deleteSummaryLevel({ ...baseDeleteResult, deleted: 3 })).toBe('success');
    expect(deleteSummaryLevel({ ...baseDeleteResult, deleted: 3, alreadyGone: 2 })).toBe('success');
    expect(deleteSummaryLevel({ ...baseDeleteResult, deleted: 0, alreadyGone: 2 })).toBe('warning');
    expect(deleteSummaryLevel({ ...baseDeleteResult, deleted: 3, failed: 1 })).toBe('warning');
    // 2.2.8: a run Discord refused outright is a warning, so a bulk run's log does not read green over a 403 channel.
    expect(deleteSummaryLevel({ ...baseDeleteResult, deleted: 0, forbidden: 2 })).toBe('warning');
    expect(deleteSummaryLevel({ ...baseDeleteResult, deleted: 3, forbidden: 1 })).toBe('warning');
  });
});

describe('formatProvenanceTooltip (#271)', () => {
  it('keeps the old sentence when nothing was already gone', () => {
    expect(formatProvenanceTooltip(1200, 300, 0)).toBe('1,200 in package, 300 deleted via Discrub');
  });

  it('splits deleted via Discrub from already gone', () => {
    expect(formatProvenanceTooltip(1200, 300, 120)).toBe('1,200 in package, 180 deleted via Discrub, 120 already gone');
  });
});
