import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders, screen, fireEvent, within } from '@/test/test-utils';
import { createAuthenticatedState } from '@/test/state-factories';
import { createMockChannel, createMockGuild } from '@/test/fixtures';
import OperatorShell from './OperatorShell';

vi.mock('@containers/ServerView/ServerView', () => ({ default: ({ variant }: { variant?: string }) => <div data-testid="serverview" data-variant={variant} /> }));
vi.mock('@components/package/PackageView', () => ({ default: () => <div data-testid="packageview" /> }));

const props = { sidebarOpen: false, onSidebarOpen: vi.fn(), onSidebarClose: vi.fn(), drawerOpen: false };
const guild = createMockGuild({ id: 'g1', name: 'Cypress Test Server' });
const general = createMockChannel({ id: 'c1', name: 'general' });
const random = createMockChannel({ id: 'c2', name: 'random' });
const withChannel = () => {
  const state = createAuthenticatedState();
  state.guild = { ...state.guild, guilds: [guild], selectedGuild: guild };
  state.channel = { ...state.channel, channels: [general, random], selectedChannel: general, selectedChannels: [] };
  return state;
};

describe('<OperatorShell />', () => {
  // Row 112 (pass 2): the user chip opens the profile window, where Sign out lives.
  it('opens the profile window from the user chip', () => {
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: withChannel() });
    fireEvent.click(screen.getByTestId('operator-user-chip'));
    expect(screen.getByTestId('profile-logout')).toBeInTheDocument();
  });

  it('renders the top bar crumb, the queue with the segment, the run card, the log, the peek and recent exports', () => {
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: withChannel() });
    expect(screen.getByTestId('operator-crumb')).toHaveTextContent('Cypress Test Server');
    expect(screen.getByTestId('operator-crumb')).toHaveTextContent('# general');
    expect(screen.getByTestId('operator-version')).not.toHaveTextContent('');
    expect(screen.getByTestId('operator-seg-servers')).toHaveAttribute('data-tour', 'servers-tab');
    expect(screen.getByTestId('operator-run-card')).toHaveAttribute('data-state', 'idle');
    expect(screen.getByTestId('operator-log')).toBeInTheDocument();
    expect(screen.getByTestId('operator-peek')).toBeInTheDocument();
    expect(screen.getByTestId('serverview')).toHaveAttribute('data-variant', 'operator');
    expect(screen.getByTestId('operator-recent')).toBeInTheDocument();
    expect(screen.queryByTestId('focus-pill')).toBeNull();
  });


  it('draws each status line once when two sessions logged a line under the same id', () => {
    const state = withChannel();
    const line = (id: string, timestamp: number, message: string) => ({ id, timestamp, level: 'info' as const, message, sessionId: `s-${timestamp}` });
    // The lines logged at boot start from id 0 in every session.
    (state as any).status = { ...(state as any).status, entries: [line('0', 1000, 'first session'), line('1', 1001, 'one'), line('0', 2000, 'second session'), line('1', 2001, 'two')] };
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(within(screen.getByTestId('operator-log')).getAllByText(/session$/)).toHaveLength(2);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('same key'))).toBe(false);
    warn.mockRestore();
  });

  it('a tile that reads Resume says how far that run got', () => {
    const state = withChannel();
    const guildId = state.guild.selectedGuild!.id;
    (state as any).workspace = { ...(state as any).workspace, bulk: { kind: 'bulkExport', mode: 'channels', guildId, total: 100, doneCount: 63, remaining: 37, thread: { parentId: 'c-1', parentName: 'general', kind: 'thread', listed: true } } };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('op-export')).toBeEnabled();
    expect(screen.getByTestId('op-export')).toHaveTextContent('Resume');
    expect(screen.getByTestId('op-export')).toHaveTextContent('63 of 100 done');
    expect(screen.getByTestId('op-purge')).toHaveTextContent('Nothing queued yet');
  });

  it('builds the queue from the ticks and the Export and Purge tiles follow it, Load All stays on the open channel', () => {
    const { store } = renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: withChannel() });
    expect(screen.getByTestId('op-export')).toBeDisabled();
    expect(screen.getByTestId('op-purge')).toBeDisabled();
    expect(screen.getByTestId('op-load-all')).toHaveTextContent('in #general');
    const ticks = screen.getAllByTestId('queue-tick');
    fireEvent.click(ticks[0]);
    fireEvent.click(ticks[1]);
    expect(store.getState().channel.selectedChannels).toHaveLength(2);
    expect(screen.getByTestId('operator-queue-count')).toHaveTextContent('2 channels queued');
    expect(screen.getByTestId('op-export')).toBeEnabled();
    expect(screen.getByTestId('op-purge')).toBeEnabled();
    fireEvent.click(screen.getByTestId('op-export'));
    expect(store.getState().app.dialogs?.bulkExport).toBe(true);
    fireEvent.click(screen.getByTestId('op-purge'));
    expect(store.getState().app.dialogs?.purge).toBe(true);
  });

  it('opens Filters, Analytics and Load Thread from the toolbar above the peek', () => {
    const state = withChannel();
    const { store } = renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    fireEvent.click(screen.getByTestId('op-filters'));
    expect(store.getState().app.dialogs?.filters).toBe(true);
    fireEvent.click(screen.getByTestId('op-load-thread'));
    expect(store.getState().app.dialogs?.threadLoad).toBe(true);
  });

  it('Open feed moves the feed to the middle and the run card to the side, Back returns', () => {
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: withChannel() });
    fireEvent.click(screen.getByTestId('op-open-feed'));
    expect(screen.queryByTestId('operator-peek')).toBeNull();
    expect(screen.getByTestId('operator-main')).toContainElement(screen.getByTestId('serverview'));
    expect(screen.getByTestId('operator-side')).toContainElement(screen.getByTestId('operator-run-card'));
    fireEvent.click(screen.getByTestId('op-open-feed'));
    expect(screen.getByTestId('operator-peek')).toBeInTheDocument();
  });

  it('marks the queue and says how far a bulk export has got', () => {
    const state = withChannel();
    state.channel = { ...state.channel, selectedChannels: [general, random] };
    state.export = { ...state.export, isExporting: true, exportProgress: { ...(state.export.exportProgress ?? {}), bulk: { currentIndex: 1, totalChannels: 2, currentChannelName: 'random' } } as never };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('queue-mark-done')).toBeInTheDocument();
    expect(screen.getByTestId('queue-mark-running')).toBeInTheDocument();
    expect(screen.getByTestId('operator-queue-count')).toHaveTextContent('1 done, 1 running, 0 queued');
    expect(screen.getByTestId('operator-run-card')).not.toHaveAttribute('data-state', 'idle');
  });

  it('counts one queued channel in the singular', () => {
    const state = withChannel();
    state.channel = { ...state.channel, selectedChannels: [general] };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('operator-queue-count')).toHaveTextContent('1 channel queued');
  });

  // 2.2.11: ticked DMs are DMs in the queue line and under the tiles. Both read channels.
  it('counts queued DMs as DMs, in the plural and the singular', () => {
    const dmA = createMockChannel({ id: 'd1', name: 'alice', type: 1 });
    const dmB = createMockChannel({ id: 'd2', name: 'bob', type: 1 });
    const state = createAuthenticatedState();
    state.guild = { ...state.guild, selectedGuild: null };
    state.dm = { ...state.dm, dms: [dmA, dmB], selectedDms: [dmA, dmB] };
    const { store, unmount } = renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(store.getState().dm.selectedDms).toHaveLength(2);
    expect(screen.getByTestId('operator-queue-count')).toHaveTextContent('2 DMs queued');
    expect(screen.getByTestId('op-export')).toHaveTextContent('2 DMs in the queue');
    expect(screen.getByTestId('op-purge')).toHaveTextContent('2 DMs in the queue');
    unmount();
    const one = createAuthenticatedState();
    one.guild = { ...one.guild, selectedGuild: null };
    one.dm = { ...one.dm, dms: [dmA, dmB], selectedDms: [dmA] };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: one });
    expect(screen.getByTestId('operator-queue-count')).toHaveTextContent('1 DM queued');
    expect(screen.getByTestId('op-export')).toHaveTextContent('1 DM in the queue');
  });

  it('with no DM ticked the DMs segment asks for DMs, and one channel under a tile is singular', () => {
    const empty = createAuthenticatedState();
    empty.guild = { ...empty.guild, selectedGuild: null };
    const { unmount } = renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: empty });
    expect(screen.getByTestId('operator-queue-count')).toHaveTextContent('Tick DMs to build a queue.');
    unmount();
    const state = withChannel();
    state.channel = { ...state.channel, selectedChannels: [general] };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('op-export')).toHaveTextContent('1 channel in the queue');
  });

  it('stops counting the queue as running once the run is over', () => {
    // A stopped Purge keeps its last progress for the summary (seen in the VM 2026-11-17: "0 done, 1 running, 0 queued" with nothing running).
    const state = withChannel();
    state.channel = { ...state.channel, selectedChannels: [general, random] };
    const bulk = { currentIndex: 0, totalChannels: 2, currentChannelName: 'general', completedStats: { deleted: 0, skipped: 0, reactionsRemoved: 0 } };
    state.purge = { ...state.purge, isPurging: false, purgeProgress: { processed: 50, deleted: 49, skipped: 1, reactionsRemoved: 0, bulk } } as never;
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.queryByTestId('queue-mark-running')).toBeNull();
    expect(screen.getByTestId('operator-queue-count')).not.toHaveTextContent('running');
  });

  it('gives the running label its own row, and the wait Discord asked for in its place (2.2.2)', () => {
    const state = withChannel();
    const bulk = { currentIndex: 0, totalChannels: 1, currentChannelName: 'general', completedStats: { deleted: 0, skipped: 0, reactionsRemoved: 0 } };
    state.purge = { ...state.purge, isPurging: true, purgeProgress: { processed: 100, deleted: 100, skipped: 0, reactionsRemoved: 0, bulk }, expectedTotal: 400, channelFraction: 0.25 };
    const { unmount } = renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('operator-label')).toHaveTextContent('Purging... Channel 1/1: general · 100 processed (100 deleted)');
    expect(screen.getByTestId('operator-pct')).toHaveTextContent('25%');
    unmount();
    state.app = { ...state.app, operationHold: { kind: 'discordWait', until: Date.now() + 8000 } };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('operator-run-card')).toHaveAttribute('data-state', 'discordWait');
    expect(screen.getByTestId('operator-state')).toHaveTextContent('Waiting on Discord');
    expect(screen.getByTestId('operation-state-headline')).toHaveTextContent(/Resumes in \d+ s, Discord asked for a wait/);
    expect(screen.queryByTestId('operator-label')).toBeNull();
    expect(screen.queryByTestId('operator-retry-now')).toBeNull();
  });

  it('keeps Retry now on the card during a retry wait (2.2.2)', () => {
    const state = withChannel();
    state.export = { ...state.export, isExporting: true };
    state.app = { ...state.app, operationHold: { kind: 'retryWait', until: Date.now() + 8000, attempt: 2, max: 5, answer: 'Discord answered HTTP 502' } };
    const { store } = renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    fireEvent.click(screen.getByTestId('operator-retry-now'));
    expect(store.getState().app.operationHold).toBeNull();
  });

  it('shows the package view under the Package segment with no run tiles', () => {
    const state = withChannel();
    state.app = { ...state.app, sidebarView: 'package' };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('packageview')).toBeInTheDocument();
    expect(screen.queryByTestId('op-load-all')).toBeNull();
    expect(screen.getByTestId('operator-crumb')).toHaveTextContent('Package');
  });

  // Row 164 (pass 3): a workspace import shows where a run would, not Nothing running.
  it('shows a workspace import in progress', () => {
    const state = withChannel();
    (state as Record<string, unknown>).workspace = { ...(state as { workspace: object }).workspace, importing: { name: 'Raid archive', messages: 12_000, total: 50_000 } };
    renderWithProviders(<OperatorShell {...props} focusedView={false} />, { preloadedState: state });
    expect(screen.getByTestId('operator-import')).toHaveTextContent('Importing Raid archive: 12,000 of 50,000 messages');
    expect(screen.queryByText('Nothing running')).toBeNull();
  });
});
