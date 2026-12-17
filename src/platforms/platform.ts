import type { App, Element, MouseButtonName, Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';

export interface Point {
  x: number;
  y: number;
}

/** The point as xa11y takes it: whole Desktop coordinates. */
export const xy = (p: Point): [number, number] => [Math.round(p.x), Math.round(p.y)];

/** Margins in points around a rect. */
export interface Frame {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const NO_FRAME: Frame = { left: 0, right: 0, top: 0, bottom: 0 };

export interface Permissions {
  accessibility: boolean;
  screenRecording: boolean;
  /** The app or binary that the permissions belong to. */
  grantTo: string;
  /** What to do when a permission is missing. */
  next?: string;
}

/** One fact of the Host that Appium needs, and what to do when it is not true. */
export interface Check {
  name: string;
  ok: boolean;
  next?: string;
}

export interface Readiness {
  /** The kind of Desktop session: `x11` or `wayland`. */
  session: string;
  checks: Check[];
  /** What to do for the first check that is not ok. */
  next?: string;
}

/** Raw input of one session: keyboard and mouse events at Desktop coordinates. */
export interface RawInput {
  /** Click at the point, `count` times, with the modifier keys in `held` down. */
  click(at: Point, options?: { button?: MouseButtonName; count?: number; held?: string[] }): Promise<void>;
  typeText(text: string): Promise<void>;
  keyDown(key: string): Promise<void>;
  /** Scroll by W3C wheel deltas in pixels: positive dx goes right, positive dy goes down. */
  wheel(at: Point, dx: number, dy: number): Promise<void>;
  /** Move the pointer to the point; while a button is held, the app gets a drag. */
  movePointer(to: Point, held: ReadonlySet<MouseButtonName>): Promise<void>;
  /** Press a mouse button at the point, where the pointer is, and keep it down. */
  pressButton(at: Point, button: MouseButtonName): Promise<void>;
  /** Release a mouse button at the point, where the pointer is. */
  releaseButton(at: Point, button: MouseButtonName): Promise<void>;
  /** Drop each press that the input keeps for its release and did not send. */
  forgetPresses?(): void;
  /** Tap a key and return when the next synthetic key can no longer carry its flags. */
  pressKey(key: string): Promise<void>;
  /** Release keys and return when the next synthetic key can no longer carry them. */
  releaseKeys(keys: string[]): Promise<void>;
  /** Throws when this Raw input sends no chord of these keys, so a caller can refuse a chord before its first key goes out. */
  refuses?(keys: string[]): void;
}

/** What a session with `appium:background` can do: the `xa11y:background` value of the session and of `GET /xa11y/status`. */
export interface BackgroundSupport {
  /** `full`: accessibility actions and Raw input reach an app that is behind other windows. `none`: the Host cannot do this. */
  input: 'full' | 'none';
  screenshots: boolean;
  /** Why the input or the screenshots are off. */
  reason?: string;
}

/** Operates an app that stays behind other windows, and never brings it to the front. */
export interface Background {
  /** What the Host gives for the app, or for any app when none is given. */
  support(app?: App): Promise<BackgroundSupport>;
  /** Raw input that goes to the process of the app, and never to the Frontmost app. */
  rawInput(app: () => App): RawInput;
  /** A PNG of the windows of the app at their Desktop positions, one pixel for each point, with the rest blank; all of screen(), or the part under the rect. */
  capture(app: App, rect?: Rect): Promise<Buffer>;
  /** The rect that capture() draws. */
  screen(): Promise<Rect>;
  /** Whether keys reach the app only after a click in its window. */
  keysNeedClick(app: App): Promise<boolean>;
  /** Brings an app to the front that has no window to activate, such as the Finder with only the desktop. */
  giveFront(app: App): Promise<void>;
  /** Why a press on the element would bring the window of its app above other windows; undefined when it would not. */
  raises(el: Element): string | undefined;
}

/** What differs between operating systems and xa11y does not cover. */
export interface Platform {
  /** The `platformName` capability of a session on this OS. */
  readonly platformName: string;
  /** The modifier that `primary` names in a Chord: Meta on macOS, Ctrl elsewhere. */
  readonly primaryModifier: string;
  /** Tells the user what to grant or start; `denied` is true when the OS refused a permission. */
  permissionHint(denied: boolean): Promise<string>;
  /** The OS permissions of the Appium process, where the OS has them. */
  permissions?(): Promise<Permissions>;
  /** What the Desktop session gives the Appium process, where the OS has no permissions to grant. */
  readiness?(): Promise<Readiness>;
  /** Why an element can have no bounds on this Host, for the error of a call that needs them. */
  readonly unplacedHint?: string;
  /** Start the app and return the pid of the process that owns its windows; with `behind`, ask the OS not to bring it to the front. */
  launch(app: string, args: string[], timeoutMs: number, behind?: boolean): Promise<number>;
  /** Whether the app owns the active window of the Desktop session. */
  isFrontmost(app: App): Promise<boolean>;
  /** The name of the Frontmost app, for error messages. */
  frontmostName(): Promise<string | undefined>;
  /** Make the app's window the active window. */
  activate(app: App, window?: Element): Promise<void>;
  /** Raw input that goes to the Frontmost app, for one session. */
  rawInput(): RawInput;
  /** Background mode, where the OS can operate an app that is behind other windows. */
  readonly background?: Background;
  /** What the keys do to the Desktop session of the user (lock it, end it) when all of them are down, in each order; the driver must never send such a chord. */
  systemChord?(keys: ReadonlySet<string>): string | undefined;
  /** The rect of each screen that the pointer can reach, read without a screen capture, where the OS gives one. */
  screens?(): Promise<Rect[]>;
  /** What the window's move and resize geometry adds around the visible frame that elementRect gives. */
  windowShadow(win: Element): Promise<Frame>;
  /** Bounds in Desktop coordinates, or null when the toolkit gives none that can be trusted. */
  elementRect(el: Element, topLevel?: Element): Promise<Rect | null>;
  /** The Stable id, or an empty string when the app gives none. */
  stableId(el: Element): string;
  /** A key that names one element for the life of the app process, or an empty string when there is none. */
  identity(el: Element): string;
  /** The OS role name of the element, for the Page source `type` attribute. */
  platformRole(el: Element): string;
  /** OS role names of scroll containers. */
  readonly scrollTypes: ReadonlySet<string>;
  /** OS role names of buttons that open a menu and share the combo_box role with a field. */
  readonly menuButtonTypes: ReadonlySet<string>;
  /** Wait after a pointer release before the next pointer event; some toolkits drop a click otherwise. */
  readonly settleAfterReleaseMs: number;
  /** Whether the element typeText of xa11y leaves the caret after the text it inserts; when not, typing goes as Raw input. */
  readonly typeTextMovesCaret: boolean;
  /** Roles whose click on the screen is a Raw click; their press action is then only for an element that shows no point to click. */
  readonly inputClickRoles: ReadonlySet<string>;
  /** Actions that a click runs before press when the element lists them, where press does something else than a click (opens a list item). */
  readonly clickActions: ReadonlyArray<'select' | 'toggle'>;
  /** Ask the process, and on Linux its process group, to quit. */
  terminate(pid: number): void;
  /** When the process started, or undefined when it does not run or the OS cannot tell; it tells a process from a later one with the same pid. */
  startedAt(pid: number): Promise<string | undefined>;
  /** The pid of a running instance of the app, matched the way launch() reads appId. */
  runningPid(appId: string): Promise<number | undefined>;
}

export function notSupportedYet(os: string, call: string): Error {
  return new errors.NotYetImplementedError(`Not supported yet on ${os}: ${call}`);
}
