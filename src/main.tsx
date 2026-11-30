import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/i18n';
import { Provider } from 'react-redux';
import App from './App';
import { store } from './app/store';
import ThemeWrapper from './theme/ThemeWrapper';
import ErrorBoundary from './components/ErrorBoundary';
import { addStatusEntry, installUnloadFlushListener } from './features/status/statusSlice';
import { setSleepImplementation } from 'discrub-core/common-utils';
import { setCallGate, setNetworkRetry } from 'discrub-core/discord-service';
import { installNetworkRetry } from './services/networkRetry';
import { throttleImmuneSleep } from './utils/workerTimers';
import { announcePageOpen } from './extension/updateHold';

// Log session start
store.dispatch(addStatusEntry({ level: 'session', message: 'New session established' }));

// #183 unload-flush arm: drain the coalesced status-log buffer on tab
// close / backgrounding so the tail of a long-running operation's log
// (up to 50 entries / 250ms worth) survives reload. The handler stays
// installed for the lifetime of the page; no uninstaller bookkeeping
// needed at the app root.
installUnloadFlushListener();

// 2.2.10: an open Discrub page holds an extension update until it closes.
announcePageOpen();

// #247: drive discrub-core's pacing waits (per-request delays, 429/202
// sleeps) from a worker timer so background-tab throttling cannot stall
// a running operation.
setSleepImplementation(throttleImmuneSleep);

// Every Discord API call waits its turn at one gate in discrub-core, 500 ms
// apart plus a little random, whatever started it. The Cypress suite
// answers every call itself and runs with the gate off; the one spec that
// checks the spacing turns it back on through `__callGate__`.
if ((window as any).Cypress) setCallGate({ minGapMs: 0 });

// 2.2.11: a request Discord gives no answer to is tried again after 10 s
// and 30 s, with the log lines, Pause, Stop and Retry now wired here. The
// Cypress suite drops answers on purpose and runs without the waits; the
// spec that checks them sets short ones through `__networkRetry__`.
installNetworkRetry(store);
if ((window as any).Cypress) setNetworkRetry({ waitSecs: [] });

// Expose Redux store on window for Cypress E2E testing, plus a work thunk
// so the preview gate can be exercised by hand (appearance.cy.ts).
if (import.meta.env.DEV) {
  (window as any).__store__ = store;
  (window as any).__callGate__ = setCallGate;
  (window as any).__networkRetry__ = setNetworkRetry;
  import('./features/guild/guildSlice').then((guild) => {
    (window as any).__thunks__ = { fetchGuilds: guild.fetchGuilds };
  });
  // 2.2.5 WP2b: the store holds rows; specs that check message content read the objects here.
  import('./features/message/messageCache').then((cache) => {
    (window as any).__messageCache__ = { get: cache.getCachedMessage };
  });
  // 2.2.5 WP4a: specs drive switching and make workspaces here (New is supporter only in the popover).
  Promise.all([import('./features/workspace/workspaceThunks'), import('./services/workspaceStore')]).then(([thunks, workspaceStore]) => {
    // Specs say 'default' for the Default workspace whatever id it was given.
    const resolve = async (wid: string) => (wid === 'default' ? workspaceStore.getDefaultWid() : wid);
    (window as any).__workspace__ = {
      switchTo: async (wid: string) => store.dispatch(thunks.switchWorkspace({ wid: await resolve(wid) })),
      create: (name: string) => workspaceStore.createWorkspace({ name }),
      get: async (wid: string) => workspaceStore.getWorkspace(await resolve(wid)),
    };
  });
}

// #263: measurement hooks for tooling/perf. Only a build made with
// VITE_PERF_HOOKS=true gets them (never a store or hosted build), so the
// loaded-set harness can drive a production bundle the way a user does.
if (import.meta.env.VITE_PERF_HOOKS === 'true') {
  (window as any).__store__ = store;
  Promise.all([import('./features/auth/authSlice'), import('./features/message/messageSlice'), import('./features/purge/purgeSlice')]).then(
    ([auth, message, purge]) => {
      (window as any).__perfThunks__ = {
        authenticateWithToken: auth.authenticateWithToken,
        fetchMessages: message.fetchMessages,
        fetchAllMessages: message.fetchAllMessages,
        deleteMessages: message.deleteMessages,
        selectAllMessages: message.selectAllMessages,
        toggleMessageSelection: message.toggleMessageSelection,
        bulkPurgeDMs: purge.bulkPurgeDMs,
      };
    },
  );
}

// Register service worker for streaming downloads in web-app mode
if ('serviceWorker' in navigator && !(typeof chrome !== 'undefined' && chrome.runtime?.id)) {
  navigator.serviceWorker.register('/sw.js');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Provider store={store}>
      <ThemeWrapper>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </ThemeWrapper>
    </Provider>
  </React.StrictMode>
);
