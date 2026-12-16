import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { inputSim, type App, type Element } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import { xy, type RawInput } from './platform';

const WHEEL_PIXELS_PER_LINE = 20;

export function rawString(el: Element, key: string): string {
  const value = el.raw[key];
  return typeof value === 'string' ? value : '';
}

const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ESRCH';

export function quit(pid: number): void {
  try {
    process.kill(pid, 'SIGTERM');
  } catch (e) {
    if (!gone(e)) {
      throw e;
    }
  }
}

export function quitGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch (e) {
    if (!gone(e)) {
      throw e;
    }
    quit(pid);
  }
}

export function groupRuns(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return !gone(e);
  }
}

/** When the process started, or undefined when it does not run or the OS cannot tell. */
export async function startedAt(pid: number): Promise<string | undefined> {
  // procps derives lstart from a boot time that moves when the clock is set, so Linux reads the start ticks instead.
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => undefined);
  if (stat !== undefined) {
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  }
  const { stdout } = await promisify(execFile)('ps', ['-o', 'lstart=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
  return stdout.trim() || undefined;
}

export interface Spawned {
  pid: number;
  /** The exit code, or null when a signal ended the process. */
  exitCode: Promise<number | null>;
}

export function spawnApp(app: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<Spawned> {
  return new Promise((resolve, reject) => {
    const child = spawn(app, args, { detached: true, stdio: 'ignore', env });
    const exitCode = new Promise<number | null>((r) => child.once('exit', (code) => r(code)));
    child.once('error', (e) => reject(new errors.SessionNotCreatedError(`Could not start '${app}': ${e.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve({ pid: child.pid as number, exitCode });
    });
  });
}

function wheelLines(pixels: number): number {
  return pixels ? Math.sign(pixels) * Math.max(1, Math.round(Math.abs(pixels) / WHEEL_PIXELS_PER_LINE)) : 0;
}

/** Raw input through xa11y, with the wheel in lines. */
export function simInput(sim = inputSim()): RawInput {
  return {
    click: (at, options) => sim.click(xy(at), options),
    typeText: (text) => sim.typeText(text),
    keyDown: (key) => sim.keyDown(key),
    wheel: (at, dx, dy) => sim.scroll(xy(at), wheelLines(dx), wheelLines(dy)),
    movePointer: (to) => sim.moveTo(xy(to)),
    pressButton: (_at, button) => sim.mouseDown(button),
    releaseButton: (_at, button) => sim.mouseUp(button),
    pressKey: (key) => sim.press(key),
    async releaseKeys(keys) {
      for (const k of keys) {
        await sim.keyUp(k);
      }
    },
  };
}

export async function mainWindow(app: App): Promise<Element | undefined> {
  const windows = await app.windows();
  return windows.find((w) => w.active) ?? windows[0];
}

export async function activateWindow(app: App, window?: Element): Promise<void> {
  const win = window ?? await mainWindow(app);
  if (!win) {
    throw new errors.NoSuchWindowError(`${app.name} has no window to activate`);
  }
  await win.activate();
}
