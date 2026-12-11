import type { Element, Rect } from '@crowecawcaw/xa11y';
import { NO_FRAME, type Frame } from '../platform';
import { placed, windowExtents } from './atspi';
import { recent } from './recent';
import { swayWindow } from './sway';
import { ownsWindow } from './x11';

/**
 * The test of xa11y (`select_backend`): a Wayland display wins, unless the session names itself X11 and has an X display.
 * xa11y then sends Raw input through uinput and gives bounds that are not screen positions.
 */
export const WAYLAND_SESSION = process.env.WAYLAND_DISPLAY !== undefined
  && !(process.env.XDG_SESSION_TYPE?.toLowerCase() === 'x11' && process.env.DISPLAY !== undefined);

export const UNPLACED_HINT = 'On a Wayland session the driver knows the position of a window only on Sway (SWAYSOCK), and not the position of a GTK 3 menu or popup';

// A window can move with no change of what the app reports, so a place serves only the lookups of one moment.
const PLACE_TTL_MS = 100;
const X11_TTL_MS = 500;

interface Place {
  frame: Rect;
  borders: Frame;
  surface: { x: number; y: number };
}

const places = recent<Place | null>(PLACE_TTL_MS);
const x11Owners = recent<boolean>(X11_TTL_MS);

const sameSize = (a: Rect, b: Rect) => a.width === b.width && a.height === b.height;

function union(rects: Rect[]): Rect | undefined {
  if (!rects.length) {
    return undefined;
  }
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
}

/**
 * The window's frame in its own surface: the whole surface, or the area of its children when the toolkit keeps a shadow or a resize margin around them.
 * Undefined unless one of the two has the size that the compositor gives the frame.
 */
async function frameInSurface(top: Element, frame: Rect): Promise<Rect | undefined> {
  const whole = await windowExtents(top);
  if (sameSize(whole, frame)) {
    return whole;
  }
  const parts = await Promise.all((await top.children()).map((child) => windowExtents(child).catch(() => undefined)));
  const inner = union(parts.filter((r): r is Rect => r !== undefined && placed(r)));
  return inner && sameSize(inner, frame) ? inner : undefined;
}

async function place(top: Element, pid: number): Promise<Place | null> {
  const shown = await swayWindow(pid, top.name ?? '');
  const inSurface = shown && await frameInSurface(top, shown.frame);
  return shown && inSurface ? { ...shown, surface: { x: shown.frame.x - inSurface.x, y: shown.frame.y - inSurface.y } } : null;
}

/** The place of a top-level window; `reuse` false reads it again, for the window itself right after a move. */
function placeOf(top: Element | undefined, reuse: boolean): Promise<Place | null> {
  const pid = top?.pid ?? null;
  if (!top || pid === null) {
    return Promise.resolve(null);
  }
  return places(`${pid}|${top.name}|${String(top.raw.object_path)}`, () => place(top, pid).catch(() => null), reuse);
}

/** What a move and a resize of a Wayland window include around its frame. */
export async function waylandBorders(win: Element): Promise<Frame> {
  return (await placeOf(win, false))?.borders ?? NO_FRAME;
}

/** Whether the window is a Wayland window: an app that runs through XWayland has an X11 window, and its bounds are screen positions. */
export async function isWaylandWindow(top: Element | undefined): Promise<boolean> {
  const pid = top?.pid ?? null;
  return pid === null || !(await x11Owners(String(pid), () => ownsWindow(pid).catch(() => false)));
}

/** Bounds of an element of a Wayland window in Desktop coordinates: the compositor gives the window, the toolkit the place in it. */
export async function waylandRect(el: Element, top: Element | undefined): Promise<Rect | null> {
  const at = await placeOf(top, el !== top);
  if (!at || el === top) {
    return at && at.frame;
  }
  const inSurface = await windowExtents(el).catch(() => null);
  if (!inSurface || !placed(inSurface)) {
    return null;
  }
  // GTK 3 gives an element of a menu or popup a screen position that is not its place in the popup, and where the compositor put the popup is not known.
  const reported = el.bounds;
  if (reported && (reported.x !== inSurface.x || reported.y !== inSurface.y)) {
    return null;
  }
  return { ...inSurface, x: at.surface.x + inSurface.x, y: at.surface.y + inSurface.y };
}
