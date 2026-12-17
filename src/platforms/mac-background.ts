import type { App, Element, MouseButtonName, Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import { rawString } from './common';
import { activateApp, capturesApps, captureApp, KEY_FLAGS, MOUSE_EVENTS, postToPid, routesToWindow, type PidEvent } from './mac-events';
import type { Background, BackgroundSupport, Point, RawInput } from './platform';

/** What the driver must know about an app to operate it from behind. */
export interface AppKind {
  /** The browser engine that draws the windows of the app; undefined for a native app. */
  engine?: 'chromium' | 'gecko';
  /** Whether the app draws its windows while other windows cover them. */
  drawsBehind: boolean;
}

const MOUSE_MOVED = 5;
// A press and its release closer together than this are not a click for AppKit.
const CLICK_HOLD_MS = 40;
// With no gap an app loses characters; a 5 ms gap lost one character in one run, and 8 ms and more lost none.
const CHAR_GAP_MS = 12;
const PROBE_TTL_MS = 30000;
const MODIFIERS = ['Shift', 'Ctrl', 'Alt', 'Meta'];
// Virtual key codes of the US keyboard. A key that goes with Ctrl or Alt needs its code; text goes as characters and needs none.
const KEY_CODES: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, '=': 24, 9: 25, 7: 26, '-': 27, 8: 28, 0: 29, ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35,
  l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47, '`': 50,
  Enter: 36, Tab: 48, Space: 49, ' ': 49, Backspace: 51, Escape: 53, Meta: 55, Shift: 56, Alt: 58, Ctrl: 59,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97, F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111,
  Insert: 114, Home: 115, PageUp: 116, Delete: 117, End: 119, PageDown: 121, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126,
};
const MENU_ROLES = new Set(['AXPopUpButton', 'AXMenuButton', 'AXMenuBarItem']);
const MODE = 'a session with appium:background';
const ONE_POINT: Rect = { x: 0, y: 0, width: 1, height: 1 };
const RAISES = `macOS puts the window of an app with an open menu above the other windows, so the app would not stay behind. ${MODE} refuses it`;

const flagsOf = (keys: Iterable<string>) => [...keys].reduce((flags, k) => flags | (MODIFIERS.includes(k) ? KEY_FLAGS[k] : 0), 0);

function clip(rect: Rect, screen: Rect): Rect {
  const x = Math.max(Math.round(rect.x), screen.x);
  const y = Math.max(Math.round(rect.y), screen.y);
  const width = Math.min(Math.round(rect.x + rect.width), screen.x + screen.width) - x;
  const height = Math.min(Math.round(rect.y + rect.height), screen.y + screen.height) - y;
  if (width < 1 || height < 1) {
    throw new errors.InvalidElementStateError('The element is not on the main screen, which is the part of the desktop that a screenshot of an app that stays behind shows');
  }
  return { x, y, width, height };
}

/** Background mode on macOS: events go to the process of the app, and a screenshot is made from the windows of the app. */
export function macBackground(kindOf: (pid: number) => Promise<AppKind>, screens: () => Promise<Rect[]>): Background {
  const kinds = new WeakMap<App, Promise<AppKind>>();
  let probe: { at: number; host: Promise<{ input?: string; screenshots?: string }> } | undefined;

  const pidOf = (app: App) => {
    if (app.pid === null) {
      throw new errors.NoSuchWindowError(`${app.name} has no process id`);
    }
    return app.pid;
  };
  const kind = (app: App) => {
    let known = kinds.get(app);
    if (!known) {
      known = kindOf(pidOf(app));
      kinds.set(app, known);
      known.catch(() => kinds.delete(app));
    }
    return known;
  };
  // These checks capture nothing: a capture can make macOS show a dialog, and GET /xa11y/status reads them on a Host that never uses background mode.
  const host = () => {
    if (!probe || Date.now() - probe.at >= PROBE_TTL_MS) {
      probe = { at: Date.now(), host: Promise.all([routesToWindow(), capturesApps().then(() => undefined, (e: Error) => e.message)]).then(([routes, screenshots]) => ({
        input: routes ? undefined : 'This macOS does not have the call that sends a mouse event to a window that is behind other windows',
        screenshots,
      })) };
    }
    return probe.host;
  };
  const stale = async (app: App) => {
    const k = await kind(app);
    if (k.engine === 'gecko') {
      return `${app.name} is a Gecko app, and it is not proven that a Gecko app draws its windows while other windows cover them`;
    }
    return k.drawsBehind ? undefined
      : `${app.name} does not draw its windows while other windows cover them, so its image would be old. Quit it, then start it through the session (appium:app), which adds --disable-backgrounding-occluded-windows`;
  };

  const off = async (app: App) => (await host()).screenshots ?? stale(app);

  return {
    async support(app) {
      const h = await host();
      if (h.input) {
        return { input: 'none', screenshots: false, reason: h.input };
      }
      // For an app, one real capture tells what the checks of the Host cannot.
      const reason = app ? await off(app) ?? await captureApp(pidOf(app), ONE_POINT).then(() => undefined, (e: Error) => e.message) : h.screenshots;
      return { input: 'full', screenshots: !reason, ...(reason ? { reason } : {}) };
    },
    async screen() {
      return (await screens())[0];
    },
    async capture(app, rect) {
      const reason = await off(app);
      if (reason) {
        throw new errors.UnableToCaptureScreen(`No screenshot in ${MODE}: ${reason}`);
      }
      return captureApp(pidOf(app), rect && clip(rect, await this.screen()));
    },
    async keysNeedClick(app) {
      return (await kind(app)).engine !== undefined;
    },
    async giveFront(app) {
      await activateApp(pidOf(app));
    },
    raises(el) {
      return MENU_ROLES.has(rawString(el, 'ax_role')) ? `A press on this element opens a menu. ${RAISES}` : undefined;
    },
    rawInput(app) {
      const held = new Set<string>();
      const coded = new Set<string>();
      const pressed = new Map<MouseButtonName, Point>();
      const refused = (what: string) => new errors.InvalidElementStateError(what);
      const send = async (events: PidEvent[]) => {
        const no = await postToPid(pidOf(app()), events);
        if (no && 'hidden' in no) {
          throw refused(`${app().name} has no window on this Space (its windows are minimized or on a different Space), so keyboard and mouse events do not reach it in ${MODE}. `
            + 'An element click through its accessibility action still works');
        }
        if (no) {
          throw refused(`No window of ${app().name} is at (${no.outside.x}, ${no.outside.y}), so the event has no window to go to in ${MODE}`);
        }
      };
      const refuses = (keys: string[]) => {
        if (keys.includes('Meta') || held.has('Meta')) {
          throw refused(`A chord with Command is refused in ${MODE}: an app that is not active does not run its menu commands, and the driver cannot tell when the app ignores the chord`);
        }
      };
      const mouse = (type: number, at: Point, button: MouseButtonName, clicks: number, flags: number): PidEvent =>
        ({ mouse: type, x: Math.round(at.x), y: Math.round(at.y), button: MOUSE_EVENTS[button].button, clicks, flags });
      const noMenu = (button: MouseButtonName, flags: number) => {
        if (button === 'right' || (button === 'left' && flags & KEY_FLAGS.Ctrl)) {
          throw refused(`A right-click, and a click with Control, opens a menu. ${RAISES}`);
        }
      };
      const clicks = (at: Point, button: MouseButtonName, count: number, flags: number) => {
        noMenu(button, flags);
        const e = MOUSE_EVENTS[button];
        const events: PidEvent[] = [mouse(MOUSE_MOVED, at, 'left', 0, flags)];
        for (let n = 1; n <= count; n++) {
          events.push({ wait: CLICK_HOLD_MS }, mouse(e.down, at, button, n, flags), { wait: CLICK_HOLD_MS }, mouse(e.up, at, button, n, flags));
        }
        return events;
      };
      /** A character with no Ctrl or Alt goes as text, so it does not depend on the keyboard layout; other keys, and a key that Shift changes to a different character, go by their key code. */
      const asText = (key: string) => {
        if ([...key].length !== 1 || held.has('Ctrl') || held.has('Alt')) {
          return undefined;
        }
        if (!held.has('Shift') || key.toLowerCase() !== key.toUpperCase()) {
          return held.has('Shift') ? key.toUpperCase() : key;
        }
        return KEY_CODES[key] === undefined ? key : undefined;
      };
      const codeOf = (key: string) => {
        const code = KEY_CODES[key] ?? KEY_CODES[key.toLowerCase()];
        if (code === undefined) {
          throw new errors.InvalidArgumentError(`The key '${key}' has no key code that ${MODE} can send with a modifier key`);
        }
        return code;
      };
      const keyEvent = (key: string, down: boolean, mods: Iterable<string> = held): PidEvent =>
        ({ key: codeOf(key), down, flags: flagsOf(mods) | (MODIFIERS.includes(key) ? 0 : KEY_FLAGS[key] ?? 0) });

      return {
        refuses,
        async click(at, options = {}) {
          await send(clicks(at, options.button ?? 'left', options.count ?? 1, flagsOf([...held, ...(options.held ?? [])])));
        },
        async typeText(text) {
          await send([{ text, gap: CHAR_GAP_MS }]);
        },
        async pressKey(key) {
          refuses([key]);
          const text = asText(key);
          await send(text === undefined ? [keyEvent(key, true), keyEvent(key, false)] : [{ text, gap: CHAR_GAP_MS }]);
        },
        async keyDown(key) {
          refuses([key]);
          if (MODIFIERS.includes(key)) {
            await send([keyEvent(key, true, [...held, key])]);
            held.add(key);
            return;
          }
          const text = asText(key);
          if (text !== undefined) {
            return send([{ text, gap: CHAR_GAP_MS }]);
          }
          await send([keyEvent(key, true)]);
          coded.add(key);
        },
        async releaseKeys(keys) {
          const events: PidEvent[] = [];
          for (const key of keys) {
            if (held.delete(key) || coded.delete(key)) {
              events.push(keyEvent(key, false));
            }
          }
          if (events.length) {
            await send(events);
          }
        },
        async wheel(at, dx, dy) {
          if ((await kind(app())).engine) {
            throw refused(`A wheel scroll does not reach ${app().name} while it is behind other windows (a Chromium or Gecko app), so ${MODE} refuses it. Scroll with a key, such as PageDown`);
          }
          await send([{ scroll: true, x: Math.round(at.x), y: Math.round(at.y), dx: Math.round(dx), dy: Math.round(dy), flags: flagsOf(held) }]);
        },
        async movePointer(to, buttons) {
          const from = [...buttons].map((b) => pressed.get(b)).find((p) => p !== undefined);
          if (buttons.size && !(from && Math.round(from.x) === Math.round(to.x) && Math.round(from.y) === Math.round(to.y))) {
            pressed.clear();
            throw refused(`A drag is refused in ${MODE}: an app that is behind other windows does not take it`);
          }
        },
        // The press goes out with its release, so a drag that is refused sends nothing.
        async pressButton(at, button) {
          noMenu(button, flagsOf(held));
          pressed.set(button, at);
        },
        forgetPresses() {
          pressed.clear();
        },
        async releaseButton(_at, button) {
          const at = pressed.get(button);
          if (at) {
            pressed.delete(button);
            await send(clicks(at, button, 1, flagsOf(held)));
          }
        },
      };
    },
  };
}
