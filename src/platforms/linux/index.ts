import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { App, type Element, type Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import { activateWindow, groupRuns, keyUps, lineWheel, mouseDown, mouseUp, moveTo, quitGroup, rawString, spawnApp, startedAt, tap } from '../common';
import { NO_FRAME, type Frame, type Platform } from '../platform';
import { isGtk4, placed, windowExtents } from './atspi';
import { readiness } from './readiness';
import { recent } from './recent';
import { isWaylandWindow, UNPLACED_HINT, WAYLAND_SESSION, waylandBorders, waylandRect } from './wayland';
import { activeWindowPid, frameExtents } from './x11';

// The shadow changes when the window gains or loses focus, so one read serves only one burst of lookups.
const FRAME_TTL_MS = 500;
const frames = recent<Rect | null>(FRAME_TTL_MS);

const LAUNCH_POLL_MS = 100;
const NO_WINDOW_GRACE_MS = 5000;
const DETACH_WAIT_MS = 2000;

const pidByName = (name: string) => App.byName(name, { timeout: 0 }).then((app) => app.pid ?? undefined);

const runningPid = (appId: string) => pidByName(appId)
  .catch(() => (appId.includes('/') ? pidByName(path.basename(appId)) : undefined))
  .catch(() => undefined);

// Chromium builds the web tree of an Electron or CEF app only when the app starts with this flag and AT-SPI is on.
const RENDERER_FLAG = '--force-renderer-accessibility';

/** Whether the executable is a Chromium app (Electron, CEF): its real folder holds Chromium's resource packs. A snap or flatpak app is not found. */
function isChromium(app: string): boolean {
  const exe = app.includes('/') ? app : (process.env.PATH ?? '').split(':').map((dir) => path.join(dir, app)).find((p) => existsSync(p));
  try {
    const dir = path.dirname(realpathSync(exe ?? ''));
    return existsSync(path.join(dir, 'resources.pak'))
      && (existsSync(path.join(dir, 'chrome_100_percent.pak')) || existsSync(path.join(dir, 'libffmpeg.so')));
  } catch {
    return false;
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function processGroup(pid: number): Promise<number | undefined> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => undefined);
  return stat === undefined ? undefined : Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]);
}

/** The apps of a started process and of the processes it started, which keep its process group after it exits. */
async function appsOf(group: number): Promise<Array<{ pid: number; app: App }>> {
  const apps: Array<{ pid: number; app: App }> = [];
  for (const app of await App.list().catch(() => [])) {
    const { pid } = app;
    if (pid !== null && (pid === group || await processGroup(pid) === group)) {
      apps.push({ pid, app });
    }
  }
  return apps;
}

/** The pid of the app that a started process shows; undefined when its process group ends with no window. */
async function shownBy(group: number, app: string, deadline: number): Promise<number | undefined> {
  let accessibleSince: number | undefined;
  for (;;) {
    const apps = await appsOf(group);
    for (const { pid, app: a } of apps) {
      if ((await a.windows().catch(() => [])).length) {
        return pid;
      }
    }
    accessibleSince = apps[0] ? accessibleSince ?? Date.now() : undefined;
    if (accessibleSince !== undefined && Date.now() - accessibleSince >= NO_WINDOW_GRACE_MS) {
      return apps[0].pid;
    }
    if (!groupRuns(group)) {
      return undefined;
    }
    if (Date.now() >= deadline) {
      if (apps[0]) {
        return apps[0].pid;
      }
      quitGroup(group);
      throw new errors.SessionNotCreatedError(`'${app}' runs, but it has no accessible app`);
    }
    await pause(LAUNCH_POLL_MS);
  }
}

async function stopped(pid: number, deadline: number): Promise<boolean> {
  while (await startedAt(pid) !== undefined) {
    if (Date.now() >= deadline) {
      return false;
    }
    await pause(LAUNCH_POLL_MS);
  }
  return true;
}

/** Starts the app; undefined when the started process exits with code 0 and shows no window. */
async function start(app: string, args: string[], deadline: number): Promise<number | undefined> {
  const chromium = isChromium(app);
  const all = chromium && !args.includes(RENDERER_FLAG) ? [...args, RENDERER_FLAG] : args;
  const started = await spawnApp(app, all, chromium ? { ...process.env, ACCESSIBILITY_ENABLED: '1' } : process.env);
  const shown = await shownBy(started.pid, app, deadline);
  if (shown !== undefined) {
    return shown;
  }
  const code = await started.exitCode;
  if (code !== 0) {
    throw new errors.SessionNotCreatedError(`'${app}' exited with ${code === null ? 'a signal' : `code ${code}`} before it showed a window`);
  }
  return undefined;
}

/** The instance of an app that left the process group of its start. */
async function detached(app: string, deadline: number): Promise<number> {
  const until = Math.min(deadline, Date.now() + DETACH_WAIT_MS);
  for (;;) {
    const pid = await runningPid(app);
    if (pid !== undefined) {
      return pid;
    }
    if (Date.now() >= until) {
      throw new errors.SessionNotCreatedError(`'${app}' exited with code 0 before it showed a window, and no instance of it runs`);
    }
    await pause(LAUNCH_POLL_MS);
  }
}

/** A single-instance app gives the request to its running instance and exits, so that instance is started again. */
async function launch(app: string, args: string[], timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  const before = await runningPid(app);
  const first = await start(app, args, deadline);
  if (first !== undefined) {
    return first;
  }
  if (before === undefined) {
    return detached(app, deadline);
  }
  quitGroup(before);
  if (!(await stopped(before, deadline))) {
    throw new errors.SessionNotCreatedError(`'${app}' took its start request to pid ${before}, and that instance did not stop`);
  }
  return (await start(app, args, deadline)) ?? detached(app, deadline);
}

async function topLevelOf(el: Element): Promise<Element> {
  let node = el;
  for (let parent = await el.parent(); parent && parent.role !== 'application'; parent = await parent.parent()) {
    node = parent;
  }
  return node;
}

/** Where the window's visible frame starts: its X11 position plus the shadow that GTK 4 draws inside it. */
function frameOrigin(top: Element): Promise<Rect | null> {
  const b = top.bounds;
  if (!b || top.pid === null) {
    return Promise.resolve(null);
  }
  const { pid } = top;
  return frames(`${pid}|${top.name}|${b.x},${b.y},${b.width},${b.height}`, () => frameExtents(pid, top.name ?? '')
    .then((f) => (f ? { x: b.x + f.left, y: b.y + f.top, width: b.width - f.left - f.right, height: b.height - f.top - f.bottom } : null))
    .catch(() => null));
}

async function gtk4Rect(el: Element, topLevel?: Element): Promise<Rect | null> {
  const top = el.role === 'window' ? el : topLevel ?? await topLevelOf(el);
  const origin = top ? await frameOrigin(top) : null;
  if (!origin || el === top) {
    return origin;
  }
  const inWindow = await windowExtents(el).catch(() => null);
  return inWindow && placed(inWindow) ? { ...inWindow, x: origin.x + inWindow.x, y: origin.y + inWindow.y } : null;
}

async function x11Rect(el: Element, topLevel?: Element): Promise<Rect | null> {
  const b = el.bounds;
  // On a Wayland session xa11y gives no bounds for the elements of a GTK 4 app that runs through XWayland; gtk4Rect needs none.
  if (b ? !placed(b) : !WAYLAND_SESSION) {
    return null;
  }
  const gtk4 = await isGtk4(String(el.raw.bus_name));
  if (gtk4 === undefined) {
    // When the toolkit check fails, only GTK 4's (0, 0) screen position is known to be wrong.
    return !b || (b.x === 0 && b.y === 0) ? null : b;
  }
  return gtk4 ? gtk4Rect(el, topLevel) : b;
}

async function elementRect(el: Element, topLevel?: Element): Promise<Rect | null> {
  if (WAYLAND_SESSION) {
    const top = el.role === 'window' ? el : topLevel ?? await topLevelOf(el);
    if (await isWaylandWindow(top)) {
      return waylandRect(el, top);
    }
  }
  return x11Rect(el, topLevel);
}

async function windowShadow(win: Element): Promise<Frame> {
  if (WAYLAND_SESSION && await isWaylandWindow(win)) {
    return waylandBorders(win);
  }
  const gtk4 = await isGtk4(String(win.raw.bus_name));
  const frame = gtk4 && win.pid !== null ? await frameExtents(win.pid, win.name ?? '').catch(() => undefined) : undefined;
  return frame ?? NO_FRAME;
}

async function hasActiveWindow(app: App): Promise<boolean> {
  if ((await app.windows().catch(() => [])).some((w) => w.active)) {
    return true;
  }
  // Chromium (Electron, CEF) never marks its frame active over AT-SPI, so the window manager decides.
  return app.pid !== null && await activeWindowPid().then((pid) => pid === app.pid, () => false);
}

export const linux: Platform = {
  platformName: 'Linux',
  primaryModifier: 'Ctrl',
  permissionHint: async () => 'Run Appium inside the Desktop session, with its DISPLAY, D-Bus session bus and AT-SPI bus (see hosts/linux/setup.sh).',
  readiness,
  unplacedHint: WAYLAND_SESSION ? UNPLACED_HINT : undefined,
  launch,
  isFrontmost: hasActiveWindow,
  async frontmostName() {
    for (const app of await App.list().catch(() => [])) {
      if (await hasActiveWindow(app)) {
        return app.name;
      }
    }
    return undefined;
  },
  activate: activateWindow,
  wheel: lineWheel,
  movePointer: moveTo,
  pressButton: mouseDown,
  releaseButton: mouseUp,
  pressKey: tap,
  releaseKeys: keyUps,
  windowShadow,
  elementRect,
  // xa11y gives the AT-SPI object path here, and it changes every time the app starts.
  stableId: (el) => (el.stableId?.startsWith('/') ? '' : el.stableId ?? ''),
  identity: (el) => `${String(el.raw.bus_name ?? '')}${String(el.raw.object_path ?? '')}`,
  platformRole: (el) => rawString(el, 'atspi_role'),
  scrollTypes: new Set(['scroll pane']),
  menuButtonTypes: new Set(),
  // GTK 4 loses a click when the pointer moves on in the same main-loop turn as the previous release (10 ms was enough on Xvfb).
  settleAfterReleaseMs: 50,
  typeTextMovesCaret: true,
  inputClickRoles: new Set(),
  clickActions: [],
  terminate: quitGroup,
  startedAt,
  runningPid,
};
