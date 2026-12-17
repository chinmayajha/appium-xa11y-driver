import type { MouseButtonName, Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import { MODIFIERS, w3cKey } from './keys';
import type { Platform, Point, RawInput } from '../platforms';

export type { Point };

interface Action {
  type: string;
  duration?: number;
  value?: string;
  button?: number;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  origin?: string | Record<string, string>;
}

export interface ActionSequence {
  type: 'pointer' | 'key' | 'wheel' | 'none';
  id: string;
  actions: Action[];
}

export interface InputState {
  pointer: Point;
  /** False when the OS pointer may be away from `pointer`. */
  synced: boolean;
  buttons: Set<MouseButtonName>;
  keys: Set<string>;
  releasedAt: number;
}

export interface ActionContext {
  platform: Platform;
  input: RawInput;
  state: InputState;
  /** The Frontmost guard, called before each Raw input event except a release. */
  guard: () => Promise<void>;
  elementCenter: (elementId: string) => Promise<Point>;
  screens: () => Promise<Rect[]>;
}

const BUTTONS: MouseButtonName[] = ['left', 'middle', 'right'];
const MOVE_STEP_MS = 16;
const DRAG_MIN_STEPS = 5;
const MAX_MOVE_STEPS = 120;

export function newInputState(): InputState {
  return { pointer: { x: 0, y: 0 }, synced: false, buttons: new Set(), keys: new Set(), releasedAt: 0 };
}

function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function afterRelease(ctx: ActionContext): Promise<void> {
  const wait = ctx.state.releasedAt + ctx.platform.settleAfterReleaseMs - Date.now();
  if (wait > 0) {
    await pause(wait);
  }
}

function heldModifiers(state: InputState): string[] {
  return [...state.keys].filter((k) => MODIFIERS.has(k));
}

async function originOf(ctx: ActionContext, origin: unknown): Promise<Point> {
  if (origin === 'viewport') {
    return { x: 0, y: 0 };
  }
  if (origin === 'pointer') {
    return ctx.state.pointer;
  }
  const id = origin && typeof origin === 'object' ? Object.values(origin)[0] : undefined;
  if (typeof id !== 'string') {
    throw new errors.InvalidArgumentError(`Unknown pointer origin ${JSON.stringify(origin)}`);
  }
  return ctx.elementCenter(id);
}

async function resolvePoint(ctx: ActionContext, a: Action): Promise<Point> {
  const o = await originOf(ctx, a.origin ?? 'viewport');
  return { x: o.x + (a.x ?? 0), y: o.y + (a.y ?? 0) };
}

function buttonOf(a: Action): MouseButtonName {
  const button = BUTTONS[a.button ?? 0];
  if (!button) {
    throw new errors.UnsupportedOperationError(`Pointer button ${a.button} is not supported; use 0 (left), 1 (middle) or 2 (right)`);
  }
  return button;
}

async function onDesktop(ctx: ActionContext, to: Point): Promise<Point> {
  const screens = await ctx.screens();
  if (!screens.some((d) => to.x >= d.x && to.y >= d.y && to.x < d.x + d.width && to.y < d.y + d.height)) {
    throw new errors.MoveTargetOutOfBoundsError(`(${to.x}, ${to.y}) is on no screen of the desktop ${JSON.stringify(screens)}`);
  }
  return to;
}

async function atPointer(ctx: ActionContext): Promise<void> {
  if (!ctx.state.synced) {
    await ctx.input.movePointer(ctx.state.pointer, ctx.state.buttons);
    ctx.state.synced = true;
  }
}

function pairedPointerUp(a: Action, next: Action | undefined): boolean {
  return next?.type === 'pointerUp' && buttonOf(next) === buttonOf(a);
}

function pairedKeyUp(key: string, next: Action | undefined): boolean {
  return !MODIFIERS.has(key) && next?.type === 'keyUp' && w3cKey(next.value ?? '') === key;
}

function clickCount(a: Action, rest: Action[]): number {
  if (!pairedPointerUp(a, rest[0])) {
    return 0;
  }
  const again = rest[1]?.type === 'pointerDown' && buttonOf(rest[1]) === buttonOf(a) && pairedPointerUp(rest[1], rest[2]);
  return again ? 2 : 1;
}

/** A platform that needs a settle after a release gets the clicks one by one, so its toolkit sees each press. */
async function click(ctx: ActionContext, button: MouseButtonName, count: number): Promise<void> {
  const each = ctx.platform.settleAfterReleaseMs > 0 ? 1 : count;
  for (let sent = 0; sent < count; sent += each) {
    await afterRelease(ctx);
    await ctx.guard();
    await ctx.input.click(ctx.state.pointer, { button, count: each, held: heldModifiers(ctx.state) });
    ctx.state.releasedAt = Date.now();
  }
  ctx.state.synced = true;
}

/** Refuses keys that are a chord that locks or ends the Desktop session of the user, in each mode and in each order. */
export function refuseSystemChord(platform: Platform, keys: Iterable<string>): void {
  const down = [...keys];
  const does = platform.systemChord?.(new Set(down));
  if (does) {
    throw new errors.InvalidArgumentError(`${down.join('+')} ${does} on the Host, so the driver does not send it`);
  }
}

/** Refuses the call before its first event when its keys, with the keys that are down, make a chord that `refuse` does not send. */
function checkChords(ctx: ActionContext, sequences: ActionSequence[], refuse: (down: Set<string>) => void): void {
  const down = new Set(ctx.state.keys);
  const ticks = Math.max(0, ...sequences.map((s) => s.actions.length));
  for (let tick = 0; tick < ticks; tick++) {
    for (const a of sequences.map((s) => s.actions[tick])) {
      if (a?.type === 'keyDown') {
        down.add(w3cKey(a.value ?? ''));
        refuse(down);
      } else if (a?.type === 'keyUp') {
        down.delete(w3cKey(a.value ?? ''));
      }
    }
  }
}

type Handler = (ctx: ActionContext, a: Action, rest: Action[]) => Promise<number>;

const ACTIONS: Record<string, Handler> = {
  async pointerMove(ctx, a) {
    const to = await onDesktop(ctx, await resolvePoint(ctx, a));
    await afterRelease(ctx);
    const from = ctx.state.pointer;
    const duration = ctx.state.synced ? a.duration ?? 0 : 0;
    const least = ctx.state.synced && ctx.state.buttons.size > 0 ? DRAG_MIN_STEPS : 1;
    const wait = Math.max(MOVE_STEP_MS, duration / MAX_MOVE_STEPS);
    const start = Date.now();
    for (let i = 1, t = 0; t < 1; i++) {
      if (duration || least > 1) {
        await pause(wait);
      }
      t = i >= MAX_MOVE_STEPS ? 1 : Math.min(duration ? (Date.now() - start) / duration : 1, i / least);
      await ctx.guard();
      ctx.state.pointer = t < 1 ? { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t } : to;
      await ctx.input.movePointer(ctx.state.pointer, ctx.state.buttons);
      ctx.state.synced = true;
    }
    return 0;
  },
  async pointerDown(ctx, a, rest) {
    const button = buttonOf(a);
    const count = clickCount(a, rest);
    if (count) {
      await click(ctx, button, count);
      return count * 2 - 1;
    }
    await afterRelease(ctx);
    await ctx.guard();
    await atPointer(ctx);
    ctx.state.buttons.add(button);
    await ctx.input.pressButton(ctx.state.pointer, button);
    return 0;
  },
  async pointerUp(ctx, a) {
    const button = buttonOf(a);
    await atPointer(ctx);
    await ctx.input.releaseButton(ctx.state.pointer, button);
    ctx.state.buttons.delete(button);
    ctx.state.releasedAt = Date.now();
    return 0;
  },
  async keyDown(ctx, a, rest) {
    const key = w3cKey(a.value ?? '');
    await ctx.guard();
    if (pairedKeyUp(key, rest[0])) {
      await ctx.input.pressKey(key);
      return 1;
    }
    ctx.state.keys.add(key);
    await ctx.input.keyDown(key);
    return 0;
  },
  async keyUp(ctx, a) {
    const key = w3cKey(a.value ?? '');
    await ctx.input.releaseKeys([key]);
    ctx.state.keys.delete(key);
    return 0;
  },
  async scroll(ctx, a) {
    const at = await onDesktop(ctx, await resolvePoint(ctx, a));
    await afterRelease(ctx);
    await ctx.guard();
    ctx.state.synced = false;
    await ctx.input.wheel(at, a.deltaX ?? 0, a.deltaY ?? 0);
    return 0;
  },
};

// xa11y's chord does not wait for its modifier release, so a key sent right after it can still carry the modifiers.
export async function pressChord(input: RawInput, key: string, held: string[]): Promise<void> {
  const down: string[] = [];
  input.refuses?.([...held, key]);
  try {
    for (const m of held) {
      await input.keyDown(m);
      down.push(m);
    }
    await input.pressKey(key);
  } finally {
    await input.releaseKeys(down.reverse());
  }
}

async function dispatch(ctx: ActionContext, a: Action, rest: Action[]): Promise<number> {
  if (a.type === 'pointerCancel') {
    throw new errors.UnsupportedOperationError('pointerCancel is not supported');
  }
  const handler = ACTIONS[a.type];
  if (!handler) {
    throw new errors.InvalidArgumentError(`Unknown action type '${a.type}'`);
  }
  return handler(ctx, a, rest);
}

function checkDurations(sequences: ActionSequence[]): void {
  for (const a of sequences.flatMap((seq) => seq.actions)) {
    if (a.duration !== undefined && !(Number.isFinite(a.duration) && a.duration >= 0)) {
      throw new errors.InvalidArgumentError(`The duration of a ${a.type} must be a finite number of 0 or more, got ${JSON.stringify(a.duration)}`);
    }
  }
}

export async function perform(ctx: ActionContext, sequences: ActionSequence[]): Promise<void> {
  checkDurations(sequences);
  checkChords(ctx, sequences, (down) => refuseSystemChord(ctx.platform, down));
  checkChords(ctx, sequences, (down) => ctx.input.refuses?.([...down]));
  try {
    await performTicks(ctx, sequences);
  } catch (e) {
    await release(ctx).catch(() => undefined);
    throw e;
  }
}

const MAX_MERGED = 3;

const quiet = (a: Action | undefined) => !a || a.type === 'pause';

/** How many ticks after `tick` the other sources only pause in, so the source `own` may merge its actions into them. */
function quietTicks(sequences: ActionSequence[], own: number, tick: number): number {
  let n = 0;
  while (n < MAX_MERGED && sequences.every((seq, j) => j === own || quiet(seq.actions[tick + n + 1]))) {
    n++;
  }
  return n;
}

async function performTicks(ctx: ActionContext, sequences: ActionSequence[]): Promise<void> {
  const merged = sequences.map(() => 0);
  const ticks = Math.max(0, ...sequences.map((s) => s.actions.length));
  for (let tick = 0; tick < ticks; tick++) {
    let idle = 0;
    for (const [i, seq] of sequences.entries()) {
      const a = seq.actions[tick];
      if (merged[i]) {
        merged[i]--;
      } else if (a?.type === 'pause') {
        idle = Math.max(idle, a.duration ?? 0);
      } else if (a) {
        merged[i] = await dispatch(ctx, a, seq.actions.slice(tick + 1, tick + 1 + quietTicks(sequences, i, tick)));
      }
    }
    if (idle) {
      await pause(idle);
    }
  }
}

async function attempt(failures: unknown[], step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (e) {
    failures.push(e);
  }
}

export async function release(ctx: ActionContext): Promise<void> {
  const failures: unknown[] = [];
  ctx.input.forgetPresses?.();
  try {
    for (const button of ctx.state.buttons) {
      await attempt(failures, () => ctx.input.releaseButton(ctx.state.pointer, button));
    }
    await attempt(failures, () => ctx.input.releaseKeys([...ctx.state.keys]));
  } finally {
    ctx.state.buttons.clear();
    ctx.state.keys.clear();
  }
  if (failures.length) {
    throw failures[0];
  }
}
