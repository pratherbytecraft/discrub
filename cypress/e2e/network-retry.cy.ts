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
});
