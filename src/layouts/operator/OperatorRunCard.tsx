import { useLoadAllAvailable, useLoadAllLabel } from '@/hooks/useLoadAllLabel';
import { useResumeLabels } from '@/hooks/useResume';
import { Box, Button, LinearProgress, Typography, alpha } from '@mui/material';
import { CloudDownload as LoadAllIcon, FileDownload as ExportIcon, DeleteSweep as PurgeIcon } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';
import { ChannelType } from 'discrub-core/discord-enum';
import { useAppDispatch, useAppSelector } from '@/app/hooks';
import { selectSidebarView, setDialogOpen, setOperationHold } from '@features/app/appSlice';
import { selectWorkspaceImporting, workspacesPopoverToggled } from '@features/workspace/workspaceSlice';
import { selectOperationSummary } from '@features/app/operationSelectors';
import { selectSelectedChannel, selectSelectedChannels } from '@features/channel/channelSlice';
import { selectSelectedDm, selectSelectedDms } from '@features/dm/dmSlice';
import { selectSelectedGuild } from '@features/guild/guildSlice';
import PauseResumeControls, { useOperationHeadline } from '@components/ui/PauseResumeControls';
import { getDmName } from '@/utils/dmListUtils';
import { useSteadyValue } from '@/hooks/useSteadyValue';

/** How often the running card takes new numbers (2.2.2). A state change is never held back. */
export const RUN_CARD_STEP_MS = 500;

const STATE_HEX: Record<string, string> = { neutral: '#8b949e', success: '#3fb950', warning: '#d29922', info: '#58a6ff', error: '#f85149' };

/**
 * The run card (Operator, 2.2.0). At rest: three start tiles. Load All works
 * on the open channel and says so; Export and Purge run over the queue
 * (option 2 of A5). While a heavy operation runs: the shared controls, a big
 * percentage, the bar, and the state name with the attempt or the reason
 * (A4, Part B).
 */
const OperatorRunCard = () => {
  const { t } = useTranslation();
  const loadAllLabel = useLoadAllLabel();
  const loadAllAvailable = useLoadAllAvailable();
  const { bulkExportLabel, purgeLabel, bulkExportResumable, purgeResumable, bulkExportResume, purgeResume } = useResumeLabels();
  const dispatch = useAppDispatch();
  // The counters move with every delete; drawing each one kept the card repainting for a whole purge.
  const liveSummary = useAppSelector(selectOperationSummary);
  const summary = useSteadyValue(liveSummary, `${liveSummary.tier}|${liveSummary.state}|${liveSummary.name}`, RUN_CARD_STEP_MS);
  const guild = useAppSelector(selectSelectedGuild);
  const channel = useAppSelector(selectSelectedChannel);
  const dm = useAppSelector(selectSelectedDm);
  const selectedChannels = useAppSelector(selectSelectedChannels);
  const selectedDms = useAppSelector(selectSelectedDms);
  const sidebarView = useAppSelector(selectSidebarView);
  const headline = useOperationHeadline();
  const running = summary.tier === 'heavy';
  // Row 164 (pass 3): a workspace import is not an operation (nothing to pause), but it says so here instead of Nothing running.
  const importing = useAppSelector(selectWorkspaceImporting);
  const dmMode = !guild;
  const queued = dmMode ? selectedDms.length : selectedChannels.length;
  // Under a tile that reads Resume: how far that run got. A thread run that
  // stopped before its list was complete has no counts to show yet.
  const queueLine = (resume: { doneCount: number; total: number; thread?: { listed: boolean } } | null) =>
    resume && resume.thread?.listed !== false
      ? t('operator.resumeProgress', { done: resume.doneCount, total: resume.total })
      : queued > 0 ? t('operator.queueCount', { count: queued, context: dmMode ? 'dm' : undefined }) : t('operator.queueNone');
  const openName = channel ? `#${channel.name}` : dm ? getDmName(dm) : '';
  const isForum = channel?.type === ChannelType.GUILD_FORUM || channel?.type === ChannelType.GUILD_MEDIA;
  const c = STATE_HEX[summary.stateColor] ?? STATE_HEX.neutral;
  const open = (dialog: 'loadAll' | 'bulkExport' | 'purge') => dispatch(setDialogOpen({ dialog, open: true }));

  if (running) {
    const pct = summary.progress != null ? Math.round(summary.progress) : null;
    const detail = summary.hold?.attempt != null ? t('operator.attempt', { attempt: summary.hold.attempt, max: summary.hold.max ?? 0 }) : summary.hold?.answer ?? '';
    return (
      <Box data-testid="operator-run-card" data-state={summary.state} sx={{ p: 2, borderRadius: 2, border: '1px solid', borderColor: alpha(c, 0.55), backgroundColor: alpha(c, 0.08), display: 'flex', flexDirection: 'column', gap: 1.25, contain: 'layout paint' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <Box sx={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: c, flexShrink: 0 }} />
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{summary.name}</Typography>
          <Typography variant="body2" data-testid="operator-state" sx={{ color: 'text.secondary' }}>{t(`operator.state.${summary.state}`)}{detail ? ` · ${detail}` : ''}</Typography>
        </Box>
        {pct != null && <Typography data-testid="operator-pct" sx={{ fontSize: 56, fontWeight: 700, lineHeight: 1, letterSpacing: '-0.02em' }}>{pct}<Box component="small" sx={{ fontSize: 24, color: 'text.secondary', fontWeight: 500, ml: 0.25 }}>%</Box></Typography>}
        {pct != null && <LinearProgress variant="determinate" value={pct} sx={{ height: 10, borderRadius: 5, '& .MuiLinearProgress-bar': { backgroundColor: c } }} />}
        {/* 2.2.2: the state and the label have rows of their own that wrap; beside the buttons they ran off the card. The big bar above is the only bar. */}
        <PauseResumeControls buttonsOnly />
        {headline && (
          <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1 }}>
            <Typography variant="body2" data-testid="operation-state-headline" sx={{ color: c, fontWeight: 600, overflowWrap: 'anywhere' }}>{headline}</Typography>
            {/* Clearing the hold ends the retry wait early, as in the shared controls. */}
            {summary.state === 'retrying' && <Button size="small" data-testid="operator-retry-now" onClick={() => dispatch(setOperationHold(null))} sx={{ minWidth: 0, px: 1, py: 0, color: c, textTransform: 'none' }}>{t('pause.retryNow')}</Button>}
            {summary.state === 'storageFull' && <Button size="small" data-testid="operator-storage-full-workspaces" onClick={() => dispatch(workspacesPopoverToggled(true))} sx={{ minWidth: 0, px: 1, py: 0, color: c, textTransform: 'none' }}>{t('workspace.title')}</Button>}
          </Box>
        )}
        {!headline && summary.label && <Typography variant="caption" data-testid="operator-label" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{summary.label}</Typography>}
        {summary.sentence && <Typography variant="body2" sx={{ color: 'text.secondary' }}>{summary.sentence}</Typography>}
      </Box>
    );
  }

  const tile = (icon: React.ReactNode, title: string, sub: string, onClick: () => void, opts: { disabled?: boolean; color?: 'primary' | 'error'; testId: string }) => (
    <Button variant="outlined" color={opts.color ?? 'inherit'} disabled={opts.disabled} onClick={onClick} data-testid={opts.testId} sx={{ flex: 1, minWidth: 140, textTransform: 'none', alignItems: 'flex-start', flexDirection: 'column', gap: 0.5, p: 1.5, borderColor: 'divider', borderRadius: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: opts.color === 'error' ? 'error.main' : 'primary.main' }}>{icon}<Typography variant="subtitle2" sx={{ fontWeight: 700, color: 'text.primary' }}>{title}</Typography></Box>
      <Typography variant="caption" sx={{ color: 'text.secondary', textAlign: 'left' }}>{sub}</Typography>
    </Button>
  );
  const isPackage = sidebarView === 'package';
  return (
    <Box data-testid="operator-run-card" data-state="idle" sx={{ p: 2, borderRadius: 2, border: '1px solid', borderColor: 'divider', backgroundColor: 'background.paper', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
        <Box sx={{ width: 10, height: 10, borderRadius: '50%', backgroundColor: importing ? STATE_HEX.info : STATE_HEX.success, flexShrink: 0 }} />
        <Typography variant="subtitle1" sx={{ fontWeight: 700 }} data-testid={importing ? 'operator-import' : undefined}>
          {importing ? t('workspace.importProgress', { name: importing.name, done: importing.messages, total: importing.total }) : t('workbench.nothingRunning')}
        </Typography>
      </Box>
      {importing && importing.total > 0 && <LinearProgress variant="determinate" value={Math.min(100, (importing.messages / importing.total) * 100)} sx={{ height: 6, borderRadius: 3 }} />}
      {isPackage ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{t('native.packageHint')}</Typography>
      ) : (
        <>
          <Box sx={{ display: 'flex', gap: 1.25, flexWrap: 'wrap' }}>
            {tile(<LoadAllIcon fontSize="small" />, loadAllLabel, openName ? t('operator.loadAllIn', { name: openName }) : t('operator.loadAllNone'), () => open('loadAll'), { disabled: !openName || isForum || !loadAllAvailable, testId: 'op-load-all' })}
            {tile(<ExportIcon fontSize="small" />, bulkExportLabel, queueLine(bulkExportResume), () => open('bulkExport'), { disabled: queued === 0 && !bulkExportResumable, testId: 'op-export' })}
            {tile(<PurgeIcon fontSize="small" />, purgeLabel, queueLine(purgeResume), () => open('purge'), { disabled: queued === 0 && !purgeResumable, color: 'error', testId: 'op-purge' })}
          </Box>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{t('operator.queueHint')}</Typography>
        </>
      )}
    </Box>
  );
};

export default OperatorRunCard;
