import { execFile } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { App, inputSim, type Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import { activateWindow, quit, rawString, simInput, startedAt } from './common';
import { macBackground, type AppKind } from './mac-background';
import { bundleOf, clearFlags, grants, manualAccessibility, postButton, postDrag, postPixelScroll, runningPids, screenRects } from './mac-events';
import { NO_FRAME, xy, type Permissions, type Platform, type RawInput } from './platform';

const run = promisify(execFile);
const APP_DIRS = ['/Applications', '/System/Applications', '/System/Applications/Utilities', `${process.env.HOME}/Applications`];

async function out(cmd: string, args: string[]): Promise<string> {
  return (await run(cmd, args)).stdout.trim();
}

async function bundleIdOf(bundle: string): Promise<string> {
  return out('plutil', ['-extract', 'CFBundleIdentifier', 'raw', `${bundle}/Contents/Info.plist`]).catch(() => '');
}

async function scanAppDirs(bundleId: string): Promise<string | undefined> {
  for (const dir of APP_DIRS.filter((d) => existsSync(d))) {
    for (const entry of readdirSync(dir).filter((e) => e.endsWith('.app'))) {
      if (await bundleIdOf(path.join(dir, entry)) === bundleId) {
        return path.join(dir, entry);
      }
    }
  }
  return undefined;
}

// mdfind gives no order, and a build folder can hold a second copy of an installed app.
const installedFirst = (hits: string[]) => hits.find((h) => APP_DIRS.includes(path.dirname(h))) ?? hits[0];

const isBundlePath = (app: string) => app.endsWith('.app') && existsSync(app);

/** An installed app by its name, such as "Notes", without case. */
function namedBundle(name: string): string | undefined {
  const want = `${name.toLowerCase()}.app`;
  for (const dir of APP_DIRS.filter((d) => existsSync(d))) {
    const entry = readdirSync(dir).find((e) => e.toLowerCase() === want);
    if (entry) {
      return path.join(dir, entry);
    }
  }
  return undefined;
}

async function bundlePath(app: string): Promise<string> {
  if (isBundlePath(app)) {
    return realpathSync(app);
  }
  const named = namedBundle(app);
  if (named) {
    return named;
  }
  const query = `kMDItemCFBundleIdentifier == "${app.replace(/"/g, '')}"`;
  const indexed = installedFirst((await out('mdfind', [query]).catch(() => '')).split('\n').filter(Boolean));
  const found = indexed ?? await scanAppDirs(app);
  if (!found) {
    throw new errors.InvalidArgumentError(`No app bundle found for '${app}'. Pass an .app path, a bundle id or the name of an installed app.`);
  }
  return found;
}

async function requiredBundleId(bundle: string): Promise<string> {
  const id = await bundleIdOf(bundle);
  if (!id) {
    throw new errors.InvalidArgumentError(`'${bundle}' has no CFBundleIdentifier`);
  }
  return id;
}

async function newestPid(bundleId: string, bundle: string, before: Set<number>, timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = [...await runningPids(bundleId, bundle)].filter((p) => !before.has(p));
    if (pids.length) {
      return Math.max(...pids);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new errors.SessionNotCreatedError(`'${bundle}' did not start within ${timeoutMs} ms`);
}

// Chromium builds the accessibility tree of web content only on request, so a web app shows an empty window without it.
const RENDERER_FLAG = '--force-renderer-accessibility';
// Without it, an AppKit app opens the windows of its last run again. A Chromium or Gecko app keeps its own session and would open the leftover YES as a file.
const PERSISTENCE_FLAG = '-ApplePersistenceIgnoreState';
type Chromium = 'electron' | 'cef';

function chromiumOf(bundle: string): Chromium | undefined {
  const frameworks = path.join(bundle, 'Contents', 'Frameworks');
  if (existsSync(path.join(frameworks, 'Electron Framework.framework'))) {
    return 'electron';
  }
  return existsSync(path.join(frameworks, 'Chromium Embedded Framework.framework')) ? 'cef' : undefined;
}

// Chromium stops drawing a window that other windows cover, so an image of the window is old; with this flag it keeps drawing.
const DRAWS_BEHIND_FLAG = '--disable-backgrounding-occluded-windows';

/** The engine of an app built on Chromium (Electron, CEF, Chrome, Edge, Brave) or Gecko (Firefox), which read their own arguments. */
function engineOf(bundle: string): AppKind['engine'] {
  const frameworks = path.join(bundle, 'Contents', 'Frameworks');
  const names = existsSync(frameworks) ? readdirSync(frameworks) : [];
  if (names.some((name) => existsSync(path.join(frameworks, name, 'Resources', 'resources.pak')))) {
    return 'chromium';
  }
  return existsSync(path.join(bundle, 'Contents', 'MacOS', 'XUL')) ? 'gecko' : undefined;
}

const commandOf = (pid: number) => out('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => '');

/** Whether a running Chromium app gives its web tree: it started with the flag, or Electron takes AXManualAccessibility. */
async function webTreeOn(pid: number, chromium: Chromium): Promise<boolean> {
  if ((await commandOf(pid)).includes(RENDERER_FLAG)) {
    return true;
  }
  return chromium === 'electron' && manualAccessibility(pid).catch(() => false);
}

async function appKind(pid: number): Promise<AppKind> {
  const bundle = await bundleOf(pid);
  const engine = bundle ? engineOf(bundle) : undefined;
  return { engine, drawsBehind: engine === undefined || (engine === 'chromium' && (await commandOf(pid)).includes(DRAWS_BEHIND_FLAG)) };
}

/** Quits the app and waits for its process to end, so a new instance can start with the flag. */
async function stop(pid: number, timeoutMs: number): Promise<void> {
  quit(pid);
  const deadline = Date.now() + timeoutMs;
  while (await startedAt(pid) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
}

// A JXA run costs about 100 ms and the screens rarely change, so pointer sequences close together share one read.
const SCREENS_TTL_MS = 2000;
let screenRead: { at: number; rects: Promise<Rect[]> } | undefined;

function screens(): Promise<Rect[]> {
  if (!screenRead || Date.now() - screenRead.at >= SCREENS_TTL_MS) {
    const read = { at: Date.now(), rects: screenRects() };
    read.rects.catch(() => {
      if (screenRead === read) {
        screenRead = undefined;
      }
    });
    screenRead = read;
  }
  return screenRead.rects;
}

async function frontmost(): Promise<App | undefined> {
  return App.foreground({ timeout: 0 }).catch(() => undefined);
}

const SERVICE_LABEL = 'appium-xa11y';
const PRIVACY_SETTINGS = 'System Settings > Privacy & Security';
const GRANT_NAMES = { accessibility: 'Accessibility', screenRecording: 'Screen & System Audio Recording' } as const;
const ALL_GRANTS = Object.values(GRANT_NAMES).join(' and ');

/** The app bundle of an executable, because System Settings lists apps and not their binaries. */
async function grantee(pid: number): Promise<string> {
  const exe = pid === process.pid ? realpathSync(process.execPath) : await out('ps', ['-o', 'comm=', '-p', String(pid)]);
  return exe.match(/^(.*?\.app)\/Contents\/MacOS\//)?.[1] ?? exe;
}

function restart(): string {
  return process.env.XPC_SERVICE_NAME === SERVICE_LABEL
    ? `restart Appium: launchctl kickstart -k gui/${process.getuid?.()}/${SERVICE_LABEL}`
    : 'start Appium again';
}

async function permissions(): Promise<Permissions> {
  const g = await grants();
  const grantTo = await grantee(g.responsiblePid);
  const missing = (['accessibility', 'screenRecording'] as const).filter((k) => !g[k]).map((k) => GRANT_NAMES[k]);
  const next = missing.length ? `Grant ${missing.join(' and ')} to ${grantTo} in ${PRIVACY_SETTINGS}, then ${restart()}` : undefined;
  return { accessibility: g.accessibility, screenRecording: g.screenRecording, grantTo, next };
}

function rawInput(): RawInput {
  const sim = inputSim();
  const viaSim = simInput(sim);
  return {
    ...viaSim,
    async wheel(at, dx, dy) {
      await sim.moveTo(xy(at));
      await postPixelScroll(at, dx, dy);
    },
    async movePointer(to, held) {
      const [button] = held;
      await (button ? postDrag(to, button) : sim.moveTo(xy(to)));
    },
    pressButton: (at, button) => postButton(at, button, true),
    releaseButton: (at, button) => postButton(at, button, false),
    async pressKey(key) {
      await sim.press(key);
      await clearFlags([key]);
    },
    async releaseKeys(keys) {
      await viaSim.releaseKeys(keys);
      await clearFlags(keys);
    },
  };
}

export const mac: Platform = {
  platformName: 'Mac',
  primaryModifier: 'Meta',
  async permissionHint(denied) {
    const p = await permissions().catch(() => undefined);
    if (!p) {
      return denied ? `Grant ${ALL_GRANTS} to the app that started Appium in ${PRIVACY_SETTINGS}, then ${restart()}` : '';
    }
    return p.next ?? (denied ? `${p.grantTo} has ${ALL_GRANTS}. If you gave one after Appium started, ${restart()}` : '');
  },
  permissions,
  async launch(app, args, timeoutMs, behind = false) {
    const bundle = await bundlePath(app);
    const id = await requiredBundleId(bundle);
    const chromium = chromiumOf(bundle);
    let before = await runningPids(id, bundle);
    // A second instance of a single-instance app (WhatsApp, Spotify, Teams) only shows an error, so a running app is reopened as a Dock click does.
    if (before.size && !args.length) {
      const pid = Math.max(...before);
      if (!chromium || await webTreeOn(pid, chromium)) {
        await run('open', [...(behind ? ['-g'] : []), '-a', bundle]);
        return pid;
      }
      await stop(pid, timeoutMs);
      before = await runningPids(id, bundle);
    }
    const engine = engineOf(bundle);
    const own = [chromium ? [RENDERER_FLAG] : engine ? [] : [PERSISTENCE_FLAG, 'YES'], behind && engine === 'chromium' ? [DRAWS_BEHIND_FLAG] : []];
    const all = [...args, ...own.filter((flag) => flag.length && !args.includes(flag[0])).flat()];
    await run('open', [...(behind ? ['-g'] : []), '-n', '-a', bundle, ...(all.length ? ['--args', ...all] : [])]);
    return newestPid(id, bundle, before, timeoutMs);
  },
  async isFrontmost(app) {
    return (await frontmost())?.pid === app.pid;
  },
  async frontmostName() {
    return (await frontmost())?.name;
  },
  async activate(app, window) {
    // AXRaise can fail after AXFrontmost already brought the app to the front (Calculator on macOS 26).
    await activateWindow(app, window).catch(async (e) => {
      if ((await frontmost())?.pid !== app.pid) {
        throw e;
      }
    });
  },
  rawInput,
  background: macBackground(appKind, screens),
  systemChord(keys) {
    const down = new Set([...keys].map((k) => k.toLowerCase()));
    if (down.has('q') && down.has('meta') && (down.has('ctrl') || down.has('shift'))) {
      return down.has('ctrl') ? 'locks the screen' : 'logs the user out';
    }
    return down.has('escape') && down.has('meta') && down.has('alt') ? 'opens the Force Quit window' : undefined;
  },
  screens,
  windowShadow: async () => NO_FRAME,
  elementRect: async (el) => el.bounds,
  stableId: (el) => el.stableId ?? '',
  identity: (el) => el.stableId ?? '',
  platformRole: (el) => rawString(el, 'ax_role'),
  scrollTypes: new Set(['AXScrollArea']),
  menuButtonTypes: new Set(['AXPopUpButton']),
  settleAfterReleaseMs: 0,
  typeTextMovesCaret: true,
  inputClickRoles: new Set(),
  clickActions: [],
  terminate: quit,
  startedAt,
  async runningPid(appId) {
    const bundle = isBundlePath(appId) ? realpathSync(appId) : namedBundle(appId);
    const id = bundle ? await bundleIdOf(bundle) : appId;
    const pids = id ? [...await runningPids(id, bundle)] : [];
    return pids.length ? Math.max(...pids) : undefined;
  },
};
