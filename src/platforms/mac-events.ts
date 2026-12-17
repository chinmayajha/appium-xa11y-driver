import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MouseButtonName, Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import { HostError } from '../errors';
import type { Permissions } from './platform';

const run = promisify(execFile);

function jxa(script: string, args: (string | number)[], timeout = 0): Promise<{ stdout: string }> {
  return run('osascript', ['-l', 'JavaScript', '-e', script, '--', ...args.map(String)], { timeout });
}

// The error of a failed run holds the whole script, so only the first line that the run wrote goes in the message.
const failed = (what: string) => (e: { stderr?: string; code?: string | number; killed?: boolean }): never => {
  throw new HostError(`${what} (${e.killed ? 'no answer in time' : e.stderr?.trim().split('\n')[0] || e.code})`);
};

// Wheel-inverting tools (Unnatural Scroll Wheels, Mos, Scroll Reverser) flip line events and
// leave continuous trackpad events alone, so a continuous pixel event scrolls the same way on every Mac.
const POST_PIXEL_SCROLL = `ObjC.import('CoreGraphics');
function run(argv) {
  const [x, y, dx, dy] = argv.map(Number);
  const e = $.CGEventCreateScrollWheelEvent2(null, $.kCGScrollEventUnitPixel, 2, -dy, -dx, 0);
  $.CGEventSetIntegerValueField(e, $.kCGScrollWheelEventIsContinuous, 1);
  $.CGEventSetLocation(e, { x, y });
  $.CGEventPost($.kCGHIDEventTap, e);
}`;

// macOS keeps the flags of the last synthetic key in its session state, and the next synthetic key copies them.
// A key-up made while that state still holds other released keys keeps them, so a modifier can stay down.
// A key that keeps Fn turns xa11y text (sent on the A key code) into Fn+A, which moves the focus to the Dock.
// A post at the HID tap clears only the HID state, and the combined session state needs its own post at the session tap.
const CLEAR_FLAGS = `ObjC.import('CoreGraphics');
function run(argv) {
  const mask = Number(argv[0]);
  const state = () => Number($.CGEventSourceFlagsState(0)) | Number($.CGEventSourceFlagsState(1));
  for (const tap of [$.kCGHIDEventTap, $.kCGSessionEventTap]) {
    const e = $.CGEventCreateKeyboardEvent(null, 63, false);
    $.CGEventSetType(e, 12);
    $.CGEventSetFlags(e, state() & ~mask);
    $.CGEventPost(tap, e);
  }
  const end = Date.now() + 1000;
  while (state() & mask) {
    if (Date.now() > end) {
      return 'held';
    }
    delay(0.005);
  }
  return 'clear';
}`;

// xa11y 0.15.4 posts a held button at (0, 0) and moves a held button as a plain move (docs/xa11y-gaps.md item 22).
const POST_MOUSE = `ObjC.import('CoreGraphics');
function run(argv) {
  const [type, x, y, button, clicks] = argv.map(Number);
  const e = $.CGEventCreateMouseEvent(null, type, { x, y }, button);
  if (clicks) {
    $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, clicks);
  }
  $.CGEventPost($.kCGHIDEventTap, e);
}`;

export const MOUSE_EVENTS: Record<MouseButtonName, { button: number; down: number; up: number; dragged: number }> = {
  left: { button: 0, down: 1, up: 2, dragged: 6 },
  right: { button: 1, down: 3, up: 4, dragged: 7 },
  middle: { button: 2, down: 25, up: 26, dragged: 27 },
};

/** Post a mouse button event at the point, which is where the pointer is. */
export async function postButton(at: { x: number; y: number }, button: MouseButtonName, down: boolean): Promise<void> {
  const e = MOUSE_EVENTS[button];
  await jxa(POST_MOUSE, [down ? e.down : e.up, at.x, at.y, e.button, 1]);
}

/** Post a pointer move with a button held, which apps take as a drag. */
export async function postDrag(to: { x: number; y: number }, button: MouseButtonName): Promise<void> {
  const e = MOUSE_EVENTS[button];
  await jxa(POST_MOUSE, [e.dragged, to.x, to.y, e.button, 0]);
}

const FUNCTION_FLAGS = 0x800000 | 0x200000;
export const KEY_FLAGS: Record<string, number> = {
  Shift: 0x20000, Ctrl: 0x40000, Alt: 0x80000, Meta: 0x100000,
  ...Object.fromEntries(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Delete', 'Insert',
    ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)].map((k) => [k, FUNCTION_FLAGS])),
};

// NSScreen frames have a bottom-left origin on the main screen; Desktop coordinates have a top-left origin.
const SCREEN_RECTS = `ObjC.import('AppKit');
function run() {
  const screens = $.NSScreen.screens;
  const mainHeight = screens.objectAtIndex(0).frame.size.height;
  const rects = [];
  for (let i = 0; i < screens.count; i++) {
    const f = screens.objectAtIndex(i).frame;
    rects.push([f.origin.x, mainHeight - f.origin.y - f.size.height, f.size.width, f.size.height].join(' '));
  }
  return rects.join('\\n');
}`;

/** The rect of each screen in Desktop coordinates. */
export async function screenRects(): Promise<Rect[]> {
  const { stdout } = await jxa(SCREEN_RECTS, []).catch(failed('The screens could not be read'));
  return stdout.trim().split('\n').map((line) => {
    const [x, y, width, height] = line.split(' ').map(Number);
    return { x, y, width, height };
  });
}

const RUNNING_PIDS = `ObjC.import('AppKit');
function run(argv) {
  const [id, bundle] = argv;
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
  const pids = [];
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i);
    if (!bundle || app.bundleURL.path.js === bundle) {
      pids.push(app.processIdentifier);
    }
  }
  return pids.join(' ');
}`;

/** The pids of the running instances of a bundle id, of every copy or only of the copy at `bundle`. */
export async function runningPids(bundleId: string, bundle?: string): Promise<Set<number>> {
  const { stdout } = await jxa(RUNNING_PIDS, bundle ? [bundleId, bundle] : [bundleId]);
  return new Set(stdout.trim().split(' ').map(Number).filter(Boolean));
}

/** Post a W3C wheel delta in pixels: positive dx goes right, positive dy goes down. */
export async function postPixelScroll(at: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await jxa(POST_PIXEL_SCROLL, [at.x, at.y, Math.round(dx), Math.round(dy)]);
}

/** Clear the flags that the released keys leave in the session state, so the next synthetic key does not carry them. */
export async function clearFlags(keys: string[]): Promise<void> {
  const mask = keys.reduce((m, k) => m | (KEY_FLAGS[k] ?? 0), 0);
  if (mask && (await jxa(CLEAR_FLAGS, [mask])).stdout.trim() === 'held') {
    throw new errors.UnknownError(`${keys.join(', ')} still held 1 s after the release, so the next key would carry them`);
  }
}

const GRANTS = `ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
ObjC.bindFunction('responsibility_get_pid_responsible_for_pid', ['int', ['int']]);
function run(argv) {
  return [$.AXIsProcessTrusted(), $.CGPreflightScreenCaptureAccess(), $.responsibility_get_pid_responsible_for_pid(Number(argv[0]))].join(' ');
}`;

/** The grants of this process, which TCC gives through its responsible process: the app that started it, or the process itself. */
export async function grants(): Promise<Pick<Permissions, 'accessibility' | 'screenRecording'> & { responsiblePid: number }> {
  const [accessibility, screenRecording, responsible] = (await jxa(GRANTS, [process.pid], 5000)).stdout.trim().split(' ');
  return { accessibility: accessibility === 'true', screenRecording: screenRecording === 'true', responsiblePid: Number(responsible) };
}

const MANUAL_ACCESSIBILITY = `ObjC.import('ApplicationServices');
function run(argv) {
  const app = $.AXUIElementCreateApplication(Number(argv[0]));
  return String($.AXUIElementSetAttributeValue(app, $('AXManualAccessibility'), $.kCFBooleanTrue));
}`;

/** Asks an Electron app to build its web accessibility tree; false when the app does not take the attribute. */
export async function manualAccessibility(pid: number): Promise<boolean> {
  const { stdout } = await jxa(MANUAL_ACCESSIBILITY, [pid]);
  return stdout.trim() === '0';
}

// A private call of SkyLight gives a mouse event its point inside the window, which AppKit needs to route an event that goes to a process.
const WINDOW_LOCATION = "ObjC.import('CoreGraphics'); ObjC.bindFunction('CGEventSetWindowLocation', ['void', ['void *', 'double', 'double']]);";

// The events go to one process, so the pointer, the keyboard focus and the Frontmost app stay as they are. AppKit routes a mouse event by the window number in field 51 and the point inside the window (fields 91 and 92 alone route nothing on macOS 26), and the bridge takes the UTF-16 units of a character only as the bytes of an NSData.
const POST_TO_PID = `ObjC.import('Foundation');
${WINDOW_LOCATION}
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', ['void', ['void *', 'unsigned long', 'void *']]);
function run(argv) {
  const pid = Number(argv[0]);
  const shown = (ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0))) || [])
    .filter((w) => w.kCGWindowOwnerPID === pid && w.kCGWindowAlpha > 0 && w.kCGWindowBounds.Width > 1 && w.kCGWindowBounds.Height > 1);
  if (!shown.some((w) => w.kCGWindowLayer === 0)) {
    return 'hidden';
  }
  const under = (x, y) => shown.find((w) => {
    const b = w.kCGWindowBounds;
    return x >= b.X && x < b.X + b.Width && y >= b.Y && y < b.Y + b.Height;
  });
  const source = $.CGEventSourceCreate(-1);
  $.CGEventSourceSetLocalEventsSuppressionInterval(source, 0);
  const inWindow = (e, w, x, y) => {
    for (const field of [51, 91, 92]) {
      $.CGEventSetIntegerValueField(e, field, w.kCGWindowNumber);
    }
    $.CGEventSetWindowLocation(e, x - w.kCGWindowBounds.X, y - w.kCGWindowBounds.Y);
  };
  const key = (code, down, flags) => {
    const e = $.CGEventCreateKeyboardEvent(source, code, down);
    $.CGEventSetFlags(e, flags);
    return e;
  };
  const LINE_KEYS = { '\\n': 36, '\\r': 36, '\\t': 48 };
  // An event that is still on its way when this process ends is lost, and a key-up that comes with its key-down can be lost too.
  const KEY_GAP = 0.012;
  for (const ev of JSON.parse(argv[1])) {
    if (ev.wait) {
      delay(ev.wait / 1000);
    } else if (ev.text !== undefined) {
      for (const ch of ev.text) {
        for (const down of [true, false]) {
          const e = key(LINE_KEYS[ch] || 0, down, 0);
          if (!(ch in LINE_KEYS)) {
            $.CGEventKeyboardSetUnicodeString(e, ch.length, $(ch).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding).bytes);
          }
          $.CGEventPostToPid(pid, e);
        }
        delay(ev.gap / 1000);
      }
    } else if (ev.key !== undefined) {
      $.CGEventPostToPid(pid, key(ev.key, ev.down, ev.flags));
      delay(KEY_GAP);
    } else {
      const w = under(ev.x, ev.y);
      if (!w) {
        return 'outside ' + ev.x + ' ' + ev.y;
      }
      let e;
      if (ev.scroll) {
        e = $.CGEventCreateScrollWheelEvent2(source, $.kCGScrollEventUnitPixel, 2, -ev.dy, -ev.dx, 0);
        $.CGEventSetIntegerValueField(e, $.kCGScrollWheelEventIsContinuous, 1);
        $.CGEventSetLocation(e, { x: ev.x, y: ev.y });
      } else {
        e = $.CGEventCreateMouseEvent(source, ev.mouse, { x: ev.x, y: ev.y }, ev.button);
        $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, ev.clicks);
      }
      $.CGEventSetFlags(e, ev.flags);
      inWindow(e, w, ev.x, ev.y);
      $.CGEventPostToPid(pid, e);
    }
  }
  delay(KEY_GAP);
  return 'sent';
}`;

/** One step of Raw input for a process: a wait, text, a key, a mouse event or a scroll, at Desktop coordinates. */
export type PidEvent =
  | { wait: number }
  | { text: string; gap: number }
  | { key: number; down: boolean; flags: number }
  | { mouse: number; x: number; y: number; button: number; clicks: number; flags: number }
  | { scroll: true; x: number; y: number; dx: number; dy: number; flags: number };

/** Why the events did not go: the app has no window on this Space, or no window of the app is at the point. */
export type PidRefusal = { hidden: true } | { outside: { x: number; y: number } };

/** Post the events to the process in order; nothing after a refused event goes out. */
export async function postToPid(pid: number, events: PidEvent[]): Promise<PidRefusal | undefined> {
  const { stdout } = await jxa(POST_TO_PID, [pid, JSON.stringify(events)]).catch(failed('The events did not go to the process'));
  const [result, x, y] = stdout.trim().split(' ');
  if (result === 'hidden') {
    return { hidden: true };
  }
  if (result === 'outside') {
    return { outside: { x: Number(x), y: Number(y) } };
  }
  if (result !== 'sent') {
    throw new HostError(`The events did not go to the process (${result})`);
  }
  return undefined;
}

// Each window of the app is drawn at its Desktop position on a black image of the main screen; when no layer-0 window of the app is on screen, its minimized windows and its windows on another Space are drawn. The call is not in the macOS 15 SDK, and the OS still has it.
const CAPTURE_APP = `ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.import('ImageIO');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
function run(argv) {
  if (typeof $.CGWindowListCreateImage !== 'function') {
    return 'missing';
  }
  if (!$.CGPreflightScreenCaptureAccess()) {
    return 'denied';
  }
  const frame = $.NSScreen.screens.objectAtIndex(0).frame;
  const W = frame.size.width;
  const H = frame.size.height;
  const whole = $.CGRectMake(0, 0, W, H);
  const list = (option) => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(option, 0))) || [];
  const imageOf = (v) => {
    const image = $.CGWindowListCreateImage(whole, $.kCGWindowListOptionIncludingWindow, v.kCGWindowNumber, $.kCGWindowImageNominalResolution);
    try {
      return Number($.CGImageGetWidth(image)) > 1 ? image : undefined;
    } catch (e) {
      return undefined;
    }
  };
  if (argv[0] === 'check') {
    return 'ready';
  }
  const pid = Number(argv[0]);
  const [x, y, w, h] = argv.length > 2 ? argv.slice(2).map(Number) : [0, 0, W, H];
  const shown = (v) => v.kCGWindowOwnerPID === pid && v.kCGWindowAlpha > 0 && v.kCGWindowBounds.Width > 1 && v.kCGWindowBounds.Height > 1;
  let wins = list($.kCGWindowListOptionOnScreenOnly).filter(shown);
  if (!wins.some((v) => v.kCGWindowLayer === 0)) {
    const away = list($.kCGWindowListOptionAll).filter((v) => shown(v) && !v.kCGWindowIsOnscreen && v.kCGWindowLayer === 0 && v.kCGWindowBounds.Height > 60);
    wins = wins.concat(away);
  }
  const ctx = $.CGBitmapContextCreate(null, w, h, 8, w * 4, $.CGColorSpaceCreateWithName($.kCGColorSpaceSRGB), $.kCGImageAlphaPremultipliedLast);
  $.CGContextSetRGBFillColor(ctx, 0, 0, 0, 1);
  $.CGContextFillRect(ctx, $.CGRectMake(0, 0, w, h));
  const place = $.CGRectMake(-x, y + h - H, W, H);
  let drawn = 0;
  // The window list is front to back, so the last window is drawn first.
  wins.reverse().forEach((v) => {
    const image = imageOf(v);
    if (image) {
      $.CGContextDrawImage(ctx, place, image);
      drawn++;
    }
  });
  if (wins.length && !drawn) {
    return 'empty';
  }
  const dest = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(argv[1]), $('public.png'), 1, null);
  $.CGImageDestinationAddImage(dest, $.CGBitmapContextCreateImage(ctx), null);
  return $.CGImageDestinationFinalize(dest) ? 'saved' : 'unsaved';
}`;

const CAPTURE_FAILURES: Record<string, string> = {
  missing: 'This macOS does not have the call that captures the windows of one app',
  denied: 'Screen Recording is not granted',
  empty: 'macOS gave no image for a window',
  unsaved: 'The image of the app could not be saved',
};

async function captureCall(args: (string | number)[]): Promise<void> {
  const out = (await jxa(CAPTURE_APP, args, 10000).catch(failed('The windows of the app could not be captured'))).stdout.trim();
  if (out !== 'ready' && out !== 'saved') {
    throw new HostError(CAPTURE_FAILURES[out] ?? `The windows of the app could not be captured (${out})`);
  }
}

let captures = 0;

/** A PNG of the windows of one app at their Desktop positions, one pixel for each point; all of the main screen, or the part under the rect, which must be whole numbers inside the main screen. */
export async function captureApp(pid: number, rect?: Rect): Promise<Buffer> {
  const file = path.join(tmpdir(), `xa11y-app-${process.pid}-${captures++}.png`);
  try {
    await captureCall([pid, file, ...(rect ? [rect.x, rect.y, rect.width, rect.height] : [])]);
    return await readFile(file);
  } finally {
    await rm(file, { force: true });
  }
}

/** Throws the reason when this Host cannot capture the windows of one app: the OS call is not there, or Screen Recording is not granted. It captures nothing. */
export async function capturesApps(): Promise<void> {
  await captureCall(['check']);
}

/** Whether this macOS has the private call that routes a mouse event to a window of a process. */
export async function routesToWindow(): Promise<boolean> {
  return jxa(`${WINDOW_LOCATION} function run() { return 'ok'; }`, [], 5000).then(() => true, () => false);
}

const ACTIVATE_APP = `ObjC.import('AppKit');
function run(argv) {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  return String(!app.isNil() && app.activateWithOptions(0));
}`;

/** Brings an app to the front through the OS, which also works for an app with no window (the Finder with only the desktop). */
export async function activateApp(pid: number): Promise<void> {
  const { stdout } = await jxa(ACTIVATE_APP, [pid], 5000).catch(failed('The app could not be brought to the front'));
  if (stdout.trim() !== 'true') {
    throw new HostError('The app could not be brought to the front');
  }
}

const BUNDLE_OF = `ObjC.import('AppKit');
function run(argv) {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  return app.isNil() || app.bundleURL.isNil() ? '' : app.bundleURL.path.js;
}`;

/** The path of the app bundle of a process, or an empty string when the process has none. */
export async function bundleOf(pid: number): Promise<string> {
  return (await jxa(BUNDLE_OF, [pid], 5000).catch(failed('The bundle of the app could not be read'))).stdout.trim();
}
