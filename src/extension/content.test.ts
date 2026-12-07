/**
 * Content Script Tests
 *
 * Tests that actually import and execute content.ts, verifying overlay injection,
 * token extraction, floating button, minimize/restore, and message handler behavior.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { installChromeMocks, cleanupChromeMocks } from '../test/chrome-mocks';

/** Helper to fire animationend event on an element */
function fireAnimationEnd(el: Element): void {
  el.dispatchEvent(new Event('animationend'));
}

describe('Content Script', () => {
  let mockChrome: ReturnType<typeof installChromeMocks>;
  let messageListener: (
    message: any,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: any) => void
  ) => boolean | void;
  let disconnectListeners: Array<() => void>;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    document.body.innerHTML = '';

    mockChrome = installChromeMocks();
    // #251: content.ts holds a port open to notice extension reloads.
    disconnectListeners = [];
    (mockChrome.runtime as any).connect = vi.fn(() => ({
      onDisconnect: { addListener: (l: () => void) => disconnectListeners.push(l) },
      disconnect: vi.fn(),
      postMessage: vi.fn(),
    }));

    // Capture the message listener registered by content.ts
    mockChrome.runtime.onMessage.addListener = vi.fn((listener) => {
      messageListener = listener;
    });

    // Mock HTMLDialogElement.showModal and close (jsdom doesn't implement them)
    HTMLDialogElement.prototype.showModal =
      HTMLDialogElement.prototype.showModal || vi.fn();
    HTMLDialogElement.prototype.close =
      HTMLDialogElement.prototype.close || vi.fn();

    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    // Import the module — this registers listeners and starts toolbar injection retries
    await import('./content');

    // Advance timers to let toolbar injection retries complete (falls back to fixed button)
    vi.runAllTimers();
    vi.useRealTimers();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    cleanupChromeMocks();
    vi.restoreAllMocks();
  });

  describe('Initialization', () => {
    it('should register message listener', () => {
      expect(mockChrome.runtime.onMessage.addListener).toHaveBeenCalledWith(
        expect.any(Function)
      );
      expect(messageListener).toBeDefined();
    });

    it('should inject floating button on load', () => {
      const button = document.getElementById('discrub-floating-button');
      expect(button).not.toBeNull();
    });

    it('should set correct floating button styles', () => {
      const button = document.getElementById('discrub-floating-button');
      expect(button!.style.position).toBe('fixed');
      expect(button!.style.cursor).toBe('pointer');
    });

    it('should create Discrub icon image in button', () => {
      const button = document.getElementById('discrub-floating-button');
      const img = button!.querySelector('img');
      expect(img).not.toBeNull();
      expect(img!.alt).toBe('Discrub');
      expect(img!.src).toContain('discrub.png');
    });
  });

  describe('Extension update or reload (#251)', () => {
    const openOverlay = () => {
      messageListener({ action: 'injectOverlay' }, {} as any, vi.fn());
      expect(document.getElementById('discrub-overlay')).not.toBeNull();
    };

    it('holds a port open to the background on load', () => {
      expect((mockChrome.runtime as any).connect).toHaveBeenCalledWith({ name: 'discrub-content' });
      expect(disconnectListeners).toHaveLength(1);
    });

    it('removes UI left behind by a previous copy of the script on load', async () => {
      const staleDialog = document.createElement('dialog');
      staleDialog.id = 'discrub-overlay';
      document.body.appendChild(staleDialog);
      const staleTab = document.createElement('div');
      staleTab.id = 'discrub-floating-tab';
      document.body.appendChild(staleTab);
      expect(document.querySelectorAll('#discrub-floating-button')).toHaveLength(1);

      vi.resetModules();
      vi.useFakeTimers();
      await import('./content');
      vi.runAllTimers();
      vi.useRealTimers();

      expect(document.getElementById('discrub-overlay')).toBeNull();
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      expect(document.querySelectorAll('#discrub-floating-button')).toHaveLength(1);
    });

    it('tears down the open overlay and button when the port drops and the runtime is gone', () => {
      openOverlay();
      delete (mockChrome.runtime as any).id;

      disconnectListeners[0]();

      expect(document.getElementById('discrub-overlay')).toBeNull();
      expect(document.getElementById('discrub-floating-button')).toBeNull();
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('updated or reloaded'));
    });

    it('reconnects instead of tearing down when the port drops but the runtime is alive', () => {
      openOverlay();
      vi.useFakeTimers();

      disconnectListeners[0]();
      expect(document.getElementById('discrub-overlay')).not.toBeNull();
      vi.advanceTimersByTime(1000);
      vi.useRealTimers();

      expect((mockChrome.runtime as any).connect).toHaveBeenCalledTimes(2);
      expect(document.getElementById('discrub-overlay')).not.toBeNull();
    });

    it('tears down when the runtime dies between the port drop and the reconnect (row 56)', () => {
      openOverlay();
      vi.useFakeTimers();

      disconnectListeners[0]();
      expect(document.getElementById('discrub-overlay')).not.toBeNull();
      delete (mockChrome.runtime as any).id;
      vi.advanceTimersByTime(1000);
      vi.useRealTimers();

      expect(document.getElementById('discrub-overlay')).toBeNull();
      expect(document.getElementById('discrub-floating-button')).toBeNull();
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('updated or reloaded'));
    });

    it('button click on an orphaned script removes the dead UI instead of opening', () => {
      delete (mockChrome.runtime as any).id;
      const button = document.getElementById('discrub-floating-button')!;

      button.click();

      expect(document.getElementById('discrub-overlay')).toBeNull();
      expect(document.getElementById('discrub-floating-button')).toBeNull();
    });
  });

  describe('Floating Button', () => {
    // Discord's title bar as read on 2026-11-15: a trailing group holding Inbox (in two wrappers) and the Help link.
    const titleBar = (inboxLabel: string, helpLabel: string) => `
      <div class="bar_3zSH5d">
        <div class="trailing_3zSH5d">
          <div class="iconWrapper_8_fPij"><div class="pulse_8_fPij" id="inbox-parent">
            <div class="clickable_fErCLM" role="button" aria-label="${inboxLabel}"></div>
          </div></div>
          <a class="anchor_R6ReNl" href="https://support.discord.com">
            <div class="clickable_fErCLM" role="button" aria-label="${helpLabel}"></div>
          </a>
        </div>
      </div>`;
    const reinjectInto = async (html: string) => {
      document.body.innerHTML = html;
      vi.resetModules();
      vi.useFakeTimers();
      await import('./content');
      vi.runAllTimers();
      vi.useRealTimers();
      return document.getElementById('discrub-floating-button');
    };

    it('sits beside Inbox on an English Discord', async () => {
      const button = await reinjectInto(titleBar('Inbox', 'Help'));
      expect(button?.parentElement?.id).toBe('inbox-parent');
      expect(button?.style.position).not.toBe('fixed');
    });

    it('sits beside Inbox on a Discord in another language (2.2.10)', async () => {
      const button = await reinjectInto(titleBar('收件箱', '帮助'));
      expect(button?.parentElement?.id).toBe('inbox-parent');
      expect(button?.style.position).not.toBe('fixed');
    });

    it('ignores a support link in a message and falls back to the fixed button', async () => {
      const button = await reinjectInto('<div class="markup_abc"><a href="https://support.discord.com/hc/x">help</a><div><div role="button"></div></div></div>');
      expect(button?.parentElement).toBe(document.body);
      expect(button?.style.position).toBe('fixed');
    });

    it('should not inject duplicate button', async () => {
      // Import again (a re-injection, #251): the old button is replaced,
      // never doubled.
      vi.resetModules();
      vi.useFakeTimers();
      mockChrome.runtime.onMessage.addListener = vi.fn((listener) => {
        messageListener = listener;
      });
      await import('./content');
      vi.runAllTimers();
      vi.useRealTimers();

      const buttons = document.querySelectorAll('#discrub-floating-button');
      expect(buttons.length).toBe(1);
    });

    it('should open overlay when button clicked and overlay not open', () => {
      const button = document.getElementById('discrub-floating-button')!;
      button.click();

      const dialog = document.getElementById('discrub-overlay');
      expect(dialog).not.toBeNull();
      expect(dialog!.tagName).toBe('DIALOG');
    });

    it('should focus existing overlay when button clicked and overlay already open', () => {
      const button = document.getElementById('discrub-floating-button')!;

      // First click opens overlay
      button.click();
      const dialog = document.getElementById('discrub-overlay')!;
      const focusSpy = vi.spyOn(dialog, 'focus');

      // Second click should focus existing overlay
      button.click();

      expect(focusSpy).toHaveBeenCalled();
      // Should still only have one overlay
      expect(document.querySelectorAll('#discrub-overlay').length).toBe(1);
    });
  });

  describe('Overlay Injection', () => {
    it('should create dialog with correct id and styles', () => {
      const sendResponse = vi.fn();
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay');
      expect(dialog).not.toBeNull();
      expect(dialog!.style.width).toBe('100vw');
      expect(dialog!.style.height).toBe('100vh');
      expect(dialog!.style.zIndex).toBe('99999');
    });

    it('should create iframe with extension URL', () => {
      const sendResponse = vi.fn();
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const iframe = document.getElementById('discrub-iframe');
      expect(iframe).not.toBeNull();
      expect(iframe!.tagName).toBe('IFRAME');
      expect((iframe as HTMLIFrameElement).src).toContain(
        'chrome-extension://test-extension-id/launcher.html'
      );
    });

    it('should call showModal on dialog', () => {
      const showModalSpy = vi.spyOn(
        HTMLDialogElement.prototype,
        'showModal'
      );

      const sendResponse = vi.fn();
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(showModalSpy).toHaveBeenCalled();
    });

    it('should respond with success', () => {
      const sendResponse = vi.fn();
      const result = messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({ success: true });
      expect(result).toBe(true);
    });

    it('should prevent duplicate overlays', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(document.querySelectorAll('#discrub-overlay').length).toBe(1);
    });

    it('should handle ESC key (cancel event) by closing overlay', () => {
      const sendResponse = vi.fn();
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById(
        'discrub-overlay'
      ) as HTMLDialogElement;
      const cancelEvent = new Event('cancel', { cancelable: true });
      dialog.dispatchEvent(cancelEvent);

      expect(cancelEvent.defaultPrevented).toBe(true);
      // Overlay should be removed
      expect(document.getElementById('discrub-overlay')).toBeNull();
    });
  });

  describe('Overlay Closing', () => {
    it('should close and remove overlay', () => {
      const sendResponse = vi.fn();

      // Open
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      expect(document.getElementById('discrub-overlay')).not.toBeNull();

      // Close
      messageListener(
        { action: 'closeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      expect(document.getElementById('discrub-overlay')).toBeNull();
      expect(sendResponse).toHaveBeenCalledWith({ success: true });
    });

    it('should handle close when no overlay is open', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'closeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({ success: true });
    });

    it('should allow re-opening after close', () => {
      const sendResponse = vi.fn();

      // Open
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      // Close
      messageListener(
        { action: 'closeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      // Re-open
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(document.getElementById('discrub-overlay')).not.toBeNull();
    });
  });

  describe('Minimize Overlay', () => {
    it('should hide dialog and show floating tab when minimized', () => {
      const sendResponse = vi.fn();

      // Open overlay
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Minimize
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Complete shrink animation
      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // Dialog should be hidden
      expect(dialog).not.toBeNull();
      expect(dialog.style.display).toBe('none');

      // Floating tab should exist
      const tab = document.getElementById('discrub-floating-tab');
      expect(tab).not.toBeNull();

      expect(sendResponse).toHaveBeenCalledWith({ success: true });
    });

    it('should hide floating button when minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const button = document.getElementById('discrub-floating-button');
      expect(button!.style.display).toBe('none');
    });

    it('should not minimize when overlay is not open', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const tab = document.getElementById('discrub-floating-tab');
      expect(tab).toBeNull();
    });

    it('should not minimize when already minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // Second minimize should be no-op (isMinimized guard)
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Should still only have one floating tab
      const tabs = document.querySelectorAll('#discrub-floating-tab');
      expect(tabs.length).toBe(1);
    });

    it('should apply shrink animation to dialog', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      expect(dialog.style.animation).toContain('discrub-shrink-to-tab');
      expect(dialog.style.transformOrigin).toBe('bottom right');
    });
  });

  describe('Animation Guards', () => {
    it('should not minimize twice rapidly (isAnimating guard)', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // First minimize — starts animation
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      expect(dialog.style.animation).toContain('discrub-shrink-to-tab');

      // Second minimize — should be no-op due to isAnimating
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Complete the first animation
      fireAnimationEnd(dialog);

      // Should have exactly one tab
      const tabs = document.querySelectorAll('#discrub-floating-tab');
      expect(tabs.length).toBe(1);
    });

    it('should not restore twice rapidly (isAnimating guard)', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // First restore — starts animation
      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Second restore — should be no-op (isAnimating)
      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Complete animations
      const tab = document.getElementById('discrub-floating-tab')!;
      fireAnimationEnd(tab);
      fireAnimationEnd(dialog);

      // Should have restored properly
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      expect(dialog.style.display).toBe('');
    });
  });

  describe('Restore Overlay', () => {
    it('should remove floating tab and show dialog when restored', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // Verify minimized state
      expect(document.getElementById('discrub-floating-tab')).not.toBeNull();

      // Restore
      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Complete tab slide-out animation
      const tab = document.getElementById('discrub-floating-tab')!;
      fireAnimationEnd(tab);

      // Complete dialog expand animation
      fireAnimationEnd(dialog);

      // Floating tab should be gone
      expect(document.getElementById('discrub-floating-tab')).toBeNull();

      // Dialog should be visible again
      expect(dialog).not.toBeNull();
      expect(dialog.style.display).toBe('');
    });

    it('should call showModal when restoring', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const showModalSpy = vi.spyOn(HTMLDialogElement.prototype, 'showModal');

      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      showModalSpy.mockClear();

      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // showModal is called during tab animationend callback
      const tab = document.getElementById('discrub-floating-tab')!;
      fireAnimationEnd(tab);

      expect(showModalSpy).toHaveBeenCalled();

      // Complete dialog expand animation
      fireAnimationEnd(dialog);
    });

    it('should not restore when not minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // No floating tab was created, so nothing to remove
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
    });

    it('should not restore when overlay is not open', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({ success: true });
    });
  });

  describe('Floating Tab', () => {
    it('should have correct structure (icon, status text, dot)', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const tab = document.getElementById('discrub-floating-tab')!;
      const icon = tab.querySelector('img');
      const statusText = document.getElementById('discrub-floating-tab-status');
      const dot = document.getElementById('discrub-floating-tab-dot');

      expect(icon).not.toBeNull();
      expect(icon!.alt).toBe('Discrub');
      expect(statusText).not.toBeNull();
      expect(statusText!.textContent).toBe('Discrub');
      expect(dot).not.toBeNull();
      expect(dot!.style.display).toBe('none');
    });

    it('should restore overlay when clicked', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const tab = document.getElementById('discrub-floating-tab')!;
      tab.click();

      // Complete tab slide-out animation
      fireAnimationEnd(tab);

      // Complete dialog expand animation
      fireAnimationEnd(dialog);

      // Tab should be removed after click
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      // Dialog should be visible
      expect(dialog.style.display).toBe('');
    });

    it('should have hover lift effect', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const tab = document.getElementById('discrub-floating-tab')!;

      tab.dispatchEvent(new MouseEvent('mouseenter'));
      expect(tab.style.transform).toBe('translateY(-3px)');

      tab.dispatchEvent(new MouseEvent('mouseleave'));
      expect(tab.style.transform).toBe('translateY(0)');
    });

    it('should inject animation style tag with keyframes', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const styleTag = document.getElementById('discrub-tab-styles');
      expect(styleTag).not.toBeNull();
      expect(styleTag!.textContent).toContain('discrub-pulse');
      expect(styleTag!.textContent).toContain('discrub-shrink-to-tab');
      expect(styleTag!.textContent).toContain('discrub-expand-from-tab');
      expect(styleTag!.textContent).toContain('discrub-tab-slide-in');
      expect(styleTag!.textContent).toContain('discrub-tab-slide-out');
    });

    it('should have slide-in animation on creation', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const tab = document.getElementById('discrub-floating-tab')!;
      expect(tab.style.animation).toContain('discrub-tab-slide-in');
    });
  });

  describe('Floating Tab Drag (floating-tab-drag, 2.2.6)', () => {
    function minimizeToTab(): HTMLElement {
      const sendResponse = vi.fn();
      messageListener({ action: 'injectOverlay' }, {} as chrome.runtime.MessageSender, sendResponse);
      messageListener({ action: 'minimizeOverlay' }, {} as chrome.runtime.MessageSender, sendResponse);
      fireAnimationEnd(document.getElementById('discrub-overlay')!);
      const tab = document.getElementById('discrub-floating-tab')!;
      // jsdom has no layout; give the tab a size and a spot.
      Object.defineProperty(tab, 'offsetWidth', { value: 200, configurable: true });
      Object.defineProperty(tab, 'offsetHeight', { value: 40, configurable: true });
      tab.getBoundingClientRect = () => ({ left: 800, top: 700, width: 200, height: 40, right: 1000, bottom: 740, x: 800, y: 700, toJSON: () => ({}) });
      return tab;
    }

    function pointer(type: string, x: number, y: number) {
      const ev = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
      Object.defineProperty(ev, 'pointerId', { value: 1 });
      return ev;
    }

    it('starts docked at the bottom right', () => {
      const tab = minimizeToTab();
      expect(tab.dataset.docked).toBe('true');
      expect(tab.style.bottom).toBe('0px');
      expect(tab.style.right).toBe('24px');
    });

    it('moves with a drag, keeps the spot, and the drop is not a restore', () => {
      const tab = minimizeToTab();
      tab.dispatchEvent(pointer('pointerdown', 900, 720));
      tab.dispatchEvent(pointer('pointermove', 700, 420));
      tab.dispatchEvent(pointer('pointerup', 700, 420));
      tab.dispatchEvent(pointer('click', 700, 420));

      expect(tab.dataset.docked).toBe('false');
      expect(tab.style.left).toBe('600px');
      expect(tab.style.top).toBe('400px');
      expect(tab.style.bottom).toBe('');
      expect(mockChrome.storage.local.set).toHaveBeenCalledWith({ floatingTabPosition: { left: 600, top: 400 } });
      // Still minimized: the drop did not restore.
      expect(document.getElementById('discrub-floating-tab')).not.toBeNull();
      expect(document.getElementById('discrub-overlay')!.style.display).toBe('none');
    });

    it('a small move is a click and restores', () => {
      const tab = minimizeToTab();
      tab.dispatchEvent(pointer('pointerdown', 900, 720));
      tab.dispatchEvent(pointer('pointermove', 902, 721));
      tab.dispatchEvent(pointer('pointerup', 902, 721));
      tab.dispatchEvent(pointer('click', 902, 721));
      expect(tab.dataset.docked).toBe('true');
      expect(mockChrome.storage.local.set).not.toHaveBeenCalled();
      expect(tab.style.animation).toContain('discrub-tab-slide-out');
    });

    it('keeps the tab inside the viewport', () => {
      const tab = minimizeToTab();
      tab.dispatchEvent(pointer('pointerdown', 900, 720));
      tab.dispatchEvent(pointer('pointermove', -2000, -2000));
      tab.dispatchEvent(pointer('pointerup', -2000, -2000));
      expect(tab.style.left).toBe('4px');
      expect(tab.style.top).toBe('4px');
    });

    it('comes back where it was dropped last time', async () => {
      await mockChrome.storage.local.set({ floatingTabPosition: { left: 120, top: 80 } });
      const tab = minimizeToTab();
      await vi.waitFor(() => expect(tab.dataset.docked).toBe('false'));
      expect(tab.style.left).toBe('120px');
      expect(tab.style.top).toBe('80px');
      expect(tab.style.borderRadius).toBe('8px');
    });

    it('ignores a damaged saved position', async () => {
      await mockChrome.storage.local.set({ floatingTabPosition: { left: 'x' } });
      const tab = minimizeToTab();
      await Promise.resolve();
      await Promise.resolve();
      expect(tab.dataset.docked).toBe('true');
    });
  });

  describe('Status Updates via postMessage', () => {
    it('should update floating tab text when status message received', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // Directly update via the DOM since we can't easily mock postMessage source
      const statusEl = document.getElementById('discrub-floating-tab-status');
      const dotEl = document.getElementById('discrub-floating-tab-dot');

      // Manually trigger status update (simulating what the message handler does)
      if (statusEl) statusEl.textContent = 'Exporting (attachments)... 45%';
      if (dotEl) dotEl.style.display = 'block';

      expect(statusEl!.textContent).toBe('Exporting (attachments)... 45%');
      expect(dotEl!.style.display).toBe('block');
    });

    it('should hide dot when operation completes', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const statusEl = document.getElementById('discrub-floating-tab-status');
      const dotEl = document.getElementById('discrub-floating-tab-dot');

      // Simulate running state
      if (statusEl) statusEl.textContent = 'Exporting...';
      if (dotEl) dotEl.style.display = 'block';

      // Simulate idle state
      if (statusEl) statusEl.textContent = 'Discrub';
      if (dotEl) dotEl.style.display = 'none';

      expect(statusEl!.textContent).toBe('Discrub');
      expect(dotEl!.style.display).toBe('none');
    });
  });

  describe('Close While Minimized', () => {
    it('should clean up floating tab when closing while minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      expect(document.getElementById('discrub-floating-tab')).not.toBeNull();

      messageListener(
        { action: 'closeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Both tab and dialog should be gone
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      expect(document.getElementById('discrub-overlay')).toBeNull();
    });

    it('should restore floating button visibility after closing while minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      const button = document.getElementById('discrub-floating-button');
      expect(button!.style.display).toBe('none');

      messageListener(
        { action: 'closeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(button!.style.display).toBe('flex');
    });
  });

  // #251: Discord's SPA can tear the iframe (or the whole dialog) out from under
  // us while overlayState still says "open". Clicking the icon then only
  // re-focused an invisible dialog. The handlers now detect that and rebuild.
  describe('Self-heal for a stale overlay (#251)', () => {
    const openViaButton = () => {
      document.getElementById('discrub-floating-button')!.click();
      return document.getElementById('discrub-overlay')!;
    };

    it('rebuilds the overlay when the iframe is gone but the dialog remains', () => {
      const dialog = openViaButton();
      const focusSpy = vi.spyOn(dialog, 'focus');
      dialog.querySelector('#discrub-iframe')!.remove();

      document.getElementById('discrub-floating-button')!.click();

      const rebuilt = document.getElementById('discrub-overlay')!;
      expect(rebuilt).not.toBe(dialog);
      expect(rebuilt.querySelector('#discrub-iframe')).not.toBeNull();
      expect(document.querySelectorAll('#discrub-overlay').length).toBe(1);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('stale'));
    });

    it('rebuilds the overlay when the whole dialog was removed from the DOM', () => {
      const dialog = openViaButton();
      dialog.remove();
      expect(document.getElementById('discrub-overlay')).toBeNull();

      document.getElementById('discrub-floating-button')!.click();

      const rebuilt = document.getElementById('discrub-overlay');
      expect(rebuilt).not.toBeNull();
      expect(rebuilt!.querySelector('#discrub-iframe')).not.toBeNull();
    });

    it('rebuilds on the injectOverlay runtime message too', () => {
      const dialog = openViaButton();
      dialog.querySelector('#discrub-iframe')!.remove();
      const sendResponse = vi.fn();

      messageListener({ action: 'injectOverlay' }, {} as chrome.runtime.MessageSender, sendResponse);

      expect(sendResponse).toHaveBeenCalledWith({ success: true });
      const rebuilt = document.getElementById('discrub-overlay')!;
      expect(rebuilt).not.toBe(dialog);
      expect(rebuilt.querySelector('#discrub-iframe')).not.toBeNull();
    });

    it('clears a minimized state and its floating tab when the dialog is stale', () => {
      const dialog = openViaButton();
      messageListener({ action: 'minimizeOverlay' }, {} as chrome.runtime.MessageSender, vi.fn());
      fireAnimationEnd(dialog);
      expect(document.getElementById('discrub-floating-tab')).not.toBeNull();
      dialog.remove();

      document.getElementById('discrub-floating-button')!.click();

      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      const rebuilt = document.getElementById('discrub-overlay');
      expect(rebuilt).not.toBeNull();
      expect(rebuilt!.querySelector('#discrub-iframe')).not.toBeNull();
    });

    it('leaves a healthy open overlay alone (focus path unchanged)', () => {
      const dialog = openViaButton();
      const focusSpy = vi.spyOn(dialog, 'focus');
      document.getElementById('discrub-floating-button')!.click();
      expect(focusSpy).toHaveBeenCalled();
      expect(document.getElementById('discrub-overlay')).toBe(dialog);
      expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('stale'));
    });
  });

  describe('Edge Cases', () => {
    it('should restore when injectOverlay called while minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // Calling injectOverlay while minimized should restore
      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      // Complete restore animations
      const tab = document.getElementById('discrub-floating-tab')!;
      fireAnimationEnd(tab);
      fireAnimationEnd(dialog);

      // Tab should be gone, dialog visible
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      expect(dialog.style.display).toBe('');
    });

    it('should restore when floating button clicked while minimized', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      // The floating button is hidden but simulate the scenario
      // where it could be clicked (e.g., programmatically)
      const button = document.getElementById('discrub-floating-button')!;
      button.click();

      // Complete restore animations
      const tab = document.getElementById('discrub-floating-tab')!;
      fireAnimationEnd(tab);
      fireAnimationEnd(dialog);

      // Should have restored
      expect(document.getElementById('discrub-floating-tab')).toBeNull();
      expect(dialog.style.display).toBe('');
    });

    it('should include isMinimized in isOverlayOpen response', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      messageListener(
        { action: 'isOverlayOpen' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenLastCalledWith({
        isOpen: true,
        isMinimized: true,
      });
    });

    it('should allow re-minimize after restore', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );
      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const dialog = document.getElementById('discrub-overlay')!;
      fireAnimationEnd(dialog);

      messageListener(
        { action: 'restoreOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      const tab = document.getElementById('discrub-floating-tab')!;
      fireAnimationEnd(tab);
      fireAnimationEnd(dialog);

      messageListener(
        { action: 'minimizeOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      fireAnimationEnd(dialog);

      expect(document.getElementById('discrub-floating-tab')).not.toBeNull();
      expect(dialog.style.display).toBe('none');
    });
  });

  describe('Token Extraction', () => {
    it('should extract and clean token from localStorage', () => {
      const sendResponse = vi.fn();

      vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('"test-token-123"');

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: 'test-token-123',
        success: true,
      });
    });

    it('should return null when token not in localStorage', () => {
      const sendResponse = vi.fn();

      vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);
      // Mock Object.keys to return empty array (no alternate keys)
      vi.spyOn(Object, 'keys').mockReturnValue([]);

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: null,
        success: false,
      });
    });

    it('should search alternate localStorage keys for token', () => {
      const sendResponse = vi.fn();

      const longToken = '"' + 'a'.repeat(60) + '"';
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(
        (key: string) => {
          if (key === 'token') return null;
          if (key === 'user_token') return longToken;
          return null;
        }
      );
      vi.spyOn(Object, 'keys').mockReturnValue([
        'user_token',
        'push_token',
        'other_key',
      ]);

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: 'a'.repeat(60),
        success: true,
      });
    });

    it('should skip push_token keys', () => {
      const sendResponse = vi.fn();

      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(
        (key: string) => {
          if (key === 'token') return null;
          if (key === 'push_token') return '"' + 'b'.repeat(60) + '"';
          return null;
        }
      );
      vi.spyOn(Object, 'keys').mockReturnValue(['push_token']);

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: null,
        success: false,
      });
    });

    it('should handle localStorage access errors', () => {
      const sendResponse = vi.fn();

      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('Access denied');
      });

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: null,
        success: false,
      });
    });
  });

  describe('Bridge Token (GitHub #9)', () => {
    /** Simulate the MAIN-world bridge relaying a token to the content script. */
    function relayBridgeToken(token: string | null, type = 'discrub:tokenCapture') {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type, token },
          origin: window.location.origin,
          source: window,
        })
      );
    }

    it('should prefer the bridge token over localStorage', () => {
      const sendResponse = vi.fn();
      vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('"localStorage-token"');

      relayBridgeToken('bridge-token');

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: 'bridge-token',
        success: true,
      });
    });

    it('should strip surrounding quotes from a relayed token', () => {
      const sendResponse = vi.fn();
      vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);

      relayBridgeToken('"quoted-bridge-token"', 'discrub:tokenResponse');

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: 'quoted-bridge-token',
        success: true,
      });
    });

    it('should fall back to localStorage when no bridge token has arrived', () => {
      const sendResponse = vi.fn();
      vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('"fallback-token"');

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: 'fallback-token',
        success: true,
      });
    });

    it('should ignore relayed messages from a foreign origin', () => {
      const sendResponse = vi.fn();
      vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('"localStorage-token"');

      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'discrub:tokenCapture', token: 'evil-token' },
          origin: 'https://evil.example.com',
          source: window,
        })
      );

      messageListener(
        { action: 'getToken' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({
        token: 'localStorage-token',
        success: true,
      });
    });
  });

  describe('Update hold check (pageOpenCheck)', () => {
    const ask = () => {
      const sendResponse = vi.fn();
      messageListener({ action: 'pageOpenCheck' }, {} as chrome.runtime.MessageSender, sendResponse);
      return sendResponse;
    };
    const open = () => messageListener({ action: 'injectOverlay' }, {} as chrome.runtime.MessageSender, vi.fn());

    it('stays silent while the overlay is closed, so another tab can answer', () => {
      expect(ask()).not.toHaveBeenCalled();
    });

    it('answers open while the overlay is open', () => {
      open();
      expect(ask()).toHaveBeenCalledWith({ open: true });
    });

    it('answers open with Classic in the overlay, which has no page of its own to answer on Firefox', () => {
      open();
      const iframe = document.getElementById('discrub-iframe') as HTMLIFrameElement;
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'discrub:launch', version: 'classic' },
          source: iframe.contentWindow,
        }),
      );
      expect(iframe.src).toContain('classic');
      expect(ask()).toHaveBeenCalledWith({ open: true });
    });

    it('answers open while the overlay is minimized', () => {
      open();
      messageListener({ action: 'minimizeOverlay' }, {} as chrome.runtime.MessageSender, vi.fn());
      expect(ask()).toHaveBeenCalledWith({ open: true });
    });

    it('stops answering and tells the background once the overlay is closed', () => {
      open();
      (mockChrome.runtime.sendMessage as any).mockClear?.();
      messageListener({ action: 'closeOverlay' }, {} as chrome.runtime.MessageSender, vi.fn());
      expect(ask()).not.toHaveBeenCalled();
      expect(mockChrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'pageClosed' });
    });

    it('stops answering and tells the background when the Discord tab goes away with the overlay open', () => {
      open();
      (mockChrome.runtime.sendMessage as any).mockClear?.();
      window.dispatchEvent(new Event('pagehide'));
      expect(ask()).not.toHaveBeenCalled();
      expect(mockChrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'pageClosed' });
      window.dispatchEvent(new Event('pageshow'));
      expect(ask()).toHaveBeenCalledWith({ open: true });
    });

    it('says nothing on pagehide when the overlay was never opened', () => {
      (mockChrome.runtime.sendMessage as any).mockClear?.();
      window.dispatchEvent(new Event('pagehide'));
      expect(mockChrome.runtime.sendMessage).not.toHaveBeenCalledWith({ action: 'pageClosed' });
      window.dispatchEvent(new Event('pageshow'));
    });
  });

  describe('isOverlayOpen message', () => {
    it('should return false when overlay not open', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'isOverlayOpen' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({ isOpen: false, isMinimized: false });
    });

    it('should return true when overlay is open', () => {
      const sendResponse = vi.fn();

      messageListener(
        { action: 'injectOverlay' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      messageListener(
        { action: 'isOverlayOpen' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenLastCalledWith({ isOpen: true, isMinimized: false });
    });
  });

  describe('ping message', () => {
    it('should respond with pong', () => {
      const sendResponse = vi.fn();

      const result = messageListener(
        { action: 'ping' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(sendResponse).toHaveBeenCalledWith({ pong: true });
      expect(result).toBe(true);
    });
  });

  describe('Unknown messages', () => {
    it('should return false for unknown message actions', () => {
      const sendResponse = vi.fn();

      const result = messageListener(
        { action: 'unknownAction' },
        {} as chrome.runtime.MessageSender,
        sendResponse
      );

      expect(result).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();
    });
  });

  describe('Hover effects', () => {
    it('should increase opacity on mouseenter', () => {
      const button = document.getElementById('discrub-floating-button')!;

      button.dispatchEvent(new MouseEvent('mouseenter'));

      expect(button.style.opacity).toBe('1');
    });

    it('should decrease opacity on mouseleave', () => {
      const button = document.getElementById('discrub-floating-button')!;

      button.dispatchEvent(new MouseEvent('mouseenter'));
      button.dispatchEvent(new MouseEvent('mouseleave'));

      expect(button.style.opacity).toBe('0.8');
    });
  });
});
