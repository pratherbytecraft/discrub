/**
 * 2.2.11: a request Discord gives no answer to is tried again after a
 * wait (10 s, then 30 s in the app). The rest of the suite runs with the
 * waits off (main.tsx); this spec turns them on, shortened, and checks
 * the status log, the spacing of the tries and the stop on the third.
 */
const MESSAGES = '**/api/v10/channels/*/messages?*';

describe('No answer from Discord', () => {
  const tries: number[] = [];
  const logLines = () =>
    cy.window().then((win) => ((win as any).__store__.getState().status.entries as { message: string }[]).map((e) => e.message));

  // Cypress and Chrome send a dropped request again by themselves a few
  // times within a second, so requests under a second apart are one try
  // of the app's. `count` tries get no answer; later ones reach the
  // suite's own stub.
  const loseFirst = (count: number) => {
    let last = 0;
    cy.intercept('GET', MESSAGES, (req) => {
      const now = Date.now();
      if (now - last > 1000) tries.push(now);
      last = now;
      if (tries.length <= count) req.reply({ forceNetworkError: true });
    });
  };

  beforeEach(() => {
    tries.length = 0;
    cy.login();
    cy.selectServer('Cypress Test Server');
  });

  it('one lost answer: the Channel still opens, and the log says what happened', () => {
    cy.window().then((win) => (win as any).__networkRetry__({ waitSecs: [2, 4] }));
    loseFirst(1);
    cy.contains('general').click();
    cy.contains('[data-testid="message-feed-row"]', 'Hello everyone! Welcome to the server.', { timeout: 30000 }).should('exist');
    logLines().then((lines) => {
      expect(lines).to.include('No answer from Discord. Trying again in 2 seconds');
      expect(lines).to.include('Discord answered, carrying on');
      expect(lines.join('\n')).not.to.contain('HTTP ?');
    });
    cy.then(() => {
      expect(tries.length, 'requests sent').to.eq(2);
      expect(tries[1] - tries[0], 'wait before the second try').to.be.greaterThan(1900);
    });
    cy.window().then((win) => {
      const app = (win as any).__store__.getState().app;
      expect(app.requestsRefusedStopped ?? false).to.eq(false);
      expect(app.operationHold ?? null).to.eq(null);
    });
  });

  it('three lost answers: 2 s, then 4 s, then the stop', () => {
    cy.window().then((win) => (win as any).__networkRetry__({ waitSecs: [2, 4] }));
    loseFirst(99);
    cy.contains('general').click();
    cy.contains('Stopped: Discord is refusing requests from this account.', { timeout: 30000 }).should('be.visible');
    logLines().then((lines) => {
      expect(lines).to.include('No answer from Discord. Trying again in 2 seconds');
      expect(lines).to.include('No answer from Discord. Trying again in 4 seconds');
      expect(lines.some((l) => l.startsWith('Discord gave no answer 3 times in a row while your connection was up.'))).to.eq(true);
      expect(lines.join('\n')).not.to.contain('HTTP ?');
    });
    cy.wait(1500);
    cy.then(() => {
      expect(tries.length, 'requests sent').to.eq(3);
      expect(tries[1] - tries[0], 'first wait').to.be.greaterThan(1900);
      expect(tries[2] - tries[1], 'second wait').to.be.greaterThan(3900);
    });
  });

  it('with the waits off (the rest of the suite) nothing is held', () => {
    loseFirst(1);
    cy.contains('general').click();
    cy.wait(3000);
    logLines().then((lines) => {
      expect(lines.some((l) => l.startsWith('No answer from Discord. Trying again'))).to.eq(false);
    });
  });

  // 2.2.11: offline during a Load All. The page in hand waits for the
  // browser to say it is online again, then loads. Nothing is skipped and
  // nobody clicks Resume.
  it('offline during a Load All: it waits for the connection, then loads every page', () => {
    const page = (start: number, count: number) => Array.from({ length: count }, (_, i) => ({
      id: String(700000000000000999n - BigInt(start + i)),
      channel_id: '801000000000000001',
      author: { id: '111222333444555666', username: 'discrub_tester', discriminator: '0', avatar: 'abc123avatar', global_name: 'Discrub Tester' },
      content: `Message ${start + i + 1}`,
      timestamp: new Date(2026, 1, 1, 0, 0, 999 - start - i).toISOString(),
      edited_timestamp: null, tts: false, mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], reactions: [], pinned: false, type: 0,
    }));
    let down = false;
    let dropped = 0;
    let served = 0;
    cy.intercept('GET', MESSAGES, (req) => {
      if (down) { dropped += 1; req.reply({ forceNetworkError: true }); return; }
      const before = new URL(req.url).searchParams.get('before');
      // Pages of 100, 100 and 30.
      const start = before ? Number(700000000000000999n - BigInt(before)) + 1 : 0;
      served += 1;
      req.reply(page(start, start >= 200 ? 30 : 100));
    });
    cy.contains('general').click();
    cy.contains('[data-testid="message-feed-row"]', 'Message 1', { timeout: 30000 }).should('exist');
    cy.window().then((win) => {
      down = true;
      Object.defineProperty(win.navigator, 'onLine', { value: false, configurable: true });
    });
    cy.contains('button', 'Load All').click();
    cy.get('[role="dialog"]').contains('button', 'Load All').click();
    cy.get('[data-testid="operation-state"]', { timeout: 15000 }).should('have.attr', 'data-state', 'connectionWait');
    cy.get('[data-testid="operation-state-headline"]').should('have.text', 'Waiting for your connection');
    cy.wait(3000);
    cy.then(() => {
      // One request went out and was dropped (the browser may send it more than once by itself); nothing new while waiting.
      expect(served, 'pages served while offline').to.eq(1);
    });
    logLines().then((lines) => {
      expect(lines.filter((l) => l === 'No connection. Waiting for it to come back')).to.have.length(1);
      expect(lines.join('\n')).not.to.match(/retrying in|Paused/i);
    });
    cy.window().then((win) => {
      down = false;
      Object.defineProperty(win.navigator, 'onLine', { value: true, configurable: true });
    });
    cy.get('[data-testid="operation-state"]', { timeout: 15000 }).should('not.exist');
    cy.window().its('__store__').invoke('getState').its('message.pagination.isLoadingAll', { timeout: 30000 }).should('not.eq', true);
    logLines().then((lines) => {
      expect(lines.filter((l) => l === 'Connection is back, carrying on')).to.have.length(1);
      expect(lines.some((l) => /Load All complete: 230 messages/.test(l)), 'all 230 loaded: ' + lines.slice(-4).join(' | ')).to.eq(true);
    });
    cy.window().then((win) => {
      const app = (win as any).__store__.getState().app;
      expect(app.discrubPaused).to.eq(false);
      expect(app.requestsRefusedStopped ?? false).to.eq(false);
      expect(app.operationHold ?? null).to.eq(null);
    });
    cy.then(() => expect(dropped, 'requests dropped').to.be.greaterThan(0));
  });
});
