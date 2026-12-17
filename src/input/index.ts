import type { Element, Rect } from '@crowecawcaw/xa11y';
import { errors } from 'appium/driver';
import type { Background, Platform, Point, RawInput } from '../platforms';
import type { Screen } from '../screen';
import type { Target } from '../target';
import type { Tree } from '../tree';
import { newInputState, perform, pressChord, refuseSystemChord, release, type ActionContext, type ActionSequence } from './actions';
import { isSpecialKey, parseChord, w3cKey } from './keys';

// Raw keyboard input on Linux cannot type control characters, so they are sent as the keys that make them.
const CONTROL_KEYS: Record<string, string> = { '\n': 'Enter', '\r': 'Enter', '\t': 'Tab' };
// A check costs a round trip to the accessibility API, so events closer together than this share one.
const GUARD_INTERVAL_MS = 100;
// An app can show a value it was given a moment later, so the value is read again before the text goes as Raw input.
const VALUE_SETTLE_MS = [0, 150];
const FRONT_WAIT_MS = [50, 150, 300];
const MULTILINE_ROLES = new Set(['text_area', 'web_area']);
// An app that just came to the front drops the first click while it activates its window (Spotify's Create menu).
const ACTIVATED_SETTLE_MS = 250;
// An app reads a value set through accessibility after a Raw key sent at once (Calendar's quick event drops the Return).
const KEY_AFTER_VALUE_MS = 300;
// A drop-down item sits in a list inside the combo box.
const DROP_DOWN_DEPTH = 2;
// An app reads Raw keys sent at once as one (LibreOffice Calc moved one cell for three Tabs).
const RAW_KEY_GAP_MS = 50;
// An app that is behind shows typed text in its value a moment later.
const TYPED_SETTLE_MS = [50, 150, 300];

/** A W3C key code that stands for a character, such as the numpad keys, becomes that character. */
function typedChar(ch: string): string {
  const key = isSpecialKey(ch) ? w3cKey(ch) : ch;
  return [...key].length === 1 ? key : ch;
}

function keyFor(ch: string, viaValue: boolean): string | undefined {
  if (isSpecialKey(ch)) {
    return w3cKey(ch);
  }
  return viaValue ? undefined : CONTROL_KEYS[ch];
}

async function inDropDown(el: Element): Promise<boolean> {
  let p = await el.parent();
  for (let depth = 0; p && depth < DROP_DOWN_DEPTH; depth++, p = await p.parent()) {
    if (p.role === 'combo_box') {
      return true;
    }
  }
  return false;
}

/** Accessibility actions first, Raw input second. Raw input goes out only while the Session app is frontmost, or to its process in background mode. */
export class Input {
  private sim: RawInput;
  private state = newInputState();
  private checkedAt = 0;

  constructor(private target: Target, private tree: Tree, private platform: Platform, private screen: Screen, private background?: Background) {
    this.sim = background ? background.rawInput(() => target.app) : platform.rawInput();
  }

  async click(id: string): Promise<void> {
    await this.front();
    const el = await this.tree.element(id);
    const raises = this.background?.raises(el);
    if (raises) {
      throw new errors.InvalidElementStateError(raises);
    }
    const at = this.platform.inputClickRoles.has(el.role) ? await this.tree.visibleCenter(id).catch(() => undefined) : undefined;
    if (at) {
      return this.rawClickAt(at);
    }
    const semantic = this.platform.clickActions.find((a) => el.actions.includes(a));
    if (semantic === 'toggle') {
      return el.toggle();
    }
    // Select leaves a drop-down list open, and press chooses the item and closes it.
    if (semantic === 'select' && !(await inDropDown(el))) {
      return el.select();
    }
    // Some elements list press and refuse it (a text field in Calendar).
    if (el.actions.includes('press') && await el.press().then(() => true, () => false)) {
      return;
    }
    if (this.background) {
      // A window that is not the key window drops the first click on a text field, so the field gets the focus through accessibility too.
      await el.focus().catch(() => undefined);
    }
    await this.rawClick(id);
  }

  private async rawClick(id: string): Promise<void> {
    await this.rawClickAt(await this.tree.visibleCenter(id));
  }

  private async rawClickAt(at: Point): Promise<void> {
    await this.guard(true);
    this.state.synced = false;
    await this.sim.click(at);
  }

  /** Put text into the element, or type it into the Frontmost app when no element is given. */
  async type(text: string, id?: string): Promise<void> {
    await this.front();
    const chars = [...text].map(typedChar);
    for (const ch of this.state.keys.size ? new Set(chars) : []) {
      refuseSystemChord(this.platform, [...this.state.keys, keyFor(ch, false) ?? ch]);
    }
    this.sim.refuses?.(chars.flatMap((ch) => keyFor(ch, false) ?? []));
    const el = id === undefined ? undefined : await this.tree.element(id);
    const clicked = el !== undefined && await el.focus().then(() => false, () => this.rawClick(id as string).then(() => true));
    // An app that is behind and draws with a browser engine takes keys only after a click in its window, and reports the focus without one.
    let clickFirst = id !== undefined && !clicked && await this.background?.keysNeedClick(this.target.app) === true;
    const beforeRaw = async () => {
      if (clickFirst) {
        clickFirst = false;
        await this.rawClick(id as string);
      }
    };
    // A field that reports its focus must still hold it when Raw text goes out, or the text reaches another control.
    // macOS shows its password window while an empty password field has the focus. It is the first window of the app, so no handle resolves until text closes it.
    let watch = id !== undefined && !this.hidden(el) && await this.hasFocus(id);
    let viaValue = this.platform.typeTextMovesCaret && Boolean(el && (el.editable || el.actions.includes('set_value')));
    // A single-line field drops a line break from its value, so Return and Tab go to it as keys.
    const singleLine = el !== undefined && !MULTILINE_ROLES.has(el.role);
    // A line break that ends the text is the Return key that sends it (a chat message); inside the text it is a new line.
    let end = chars.length;
    while (end > 0 && chars[end - 1] in CONTROL_KEYS) {
      end--;
    }
    let run = '';
    for (const [i, ch] of chars.entries()) {
      const key = keyFor(ch, viaValue && !singleLine && i < end);
      if (!key) {
        run += ch;
        continue;
      }
      if (await this.typeRun(run, beforeRaw, viaValue ? el : undefined, id, watch)) {
        await new Promise((r) => setTimeout(r, KEY_AFTER_VALUE_MS));
      }
      // The app gets Raw input after accessibility calls that come later, so the text after a Raw key stays Raw to keep its order.
      viaValue = false;
      run = '';
      await this.guard();
      await beforeRaw();
      await this.sim.pressKey(key);
      await new Promise((r) => setTimeout(r, RAW_KEY_GAP_MS));
      // A Raw Tab or Return can move the focus on purpose.
      watch = false;
    }
    await this.typeRun(run, beforeRaw, viaValue ? el : undefined, id, watch);
  }

  /** An app that is behind takes no primary+a, so there a password field gets no text through its value: the driver could not type it only once. */
  private hidden(el?: Element): boolean {
    return Boolean(this.background && el?.password);
  }

  /** Types the run through the element's value, or as Raw input when there is no element, it refuses, or its value stays the same; true when the value took it. */
  private async typeRun(run: string, beforeRaw: () => Promise<void>, el?: Element, id?: string, watch = false): Promise<boolean> {
    if (!run) {
      return false;
    }
    const hidden = this.hidden(el);
    const byValue = el && id !== undefined && !hidden ? await this.typedByValue(run, el, id) : 'refused';
    if (byValue === 'took') {
      return true;
    }
    await this.guard();
    await this.keepsFocus(watch, id, 'The field lost keyboard focus before the text was typed, so nothing was sent');
    if (this.background && (hidden || byValue === 'unseen')) {
      // A field that hides its value gets the text in the place of what it has, as without background mode. The write ends the edit of the field, so it gets the focus again.
      await el?.setValue('').catch(() => undefined);
      await el?.focus().catch(() => undefined);
    } else if (byValue === 'unseen') {
      // A password field took the text and hides it; it was empty before, so emptying it loses nothing and types the text once.
      const all = parseChord('primary+a', this.platform.primaryModifier);
      await pressChord(this.sim, all.key, all.held);
      await this.sim.pressKey('Backspace');
    }
    await beforeRaw();
    const shown = this.background && id !== undefined && !hidden ? await this.shownValue(id) : undefined;
    await this.sim.typeText(run);
    await this.keepsFocus(watch, id, 'The field lost keyboard focus while the text was typed, so some of the text can be in a different control');
    if (shown !== undefined && !(await this.valueChanged(id as string, shown))) {
      throw new errors.InvalidElementStateError(`The text did not reach the element: its value did not change. ${this.target.app.name} is behind other windows, `
        + 'where keys reach only the control that has the keyboard focus of the app');
    }
    return false;
  }

  /** The value that an editable element shows, or undefined when the element shows none (a password field) and typed text cannot be read back. */
  private async shownValue(id: string): Promise<string | undefined> {
    const el = await this.tree.element(id).catch(() => undefined);
    return el && el.editable && !el.password && typeof el.value === 'string' ? el.value : undefined;
  }

  private async valueChanged(id: string, before: string): Promise<boolean> {
    for (const wait of TYPED_SETTLE_MS) {
      await new Promise((r) => setTimeout(r, wait));
      if (await this.shownValue(id) !== before) {
        return true;
      }
    }
    return false;
  }

  private hasFocus(id: string): Promise<boolean> {
    return this.tree.element(id).then((e) => e.focused === true, () => false);
  }

  private async keepsFocus(watch: boolean, id: string | undefined, lost: string): Promise<void> {
    if (watch && !(await this.hasFocus(id as string))) {
      throw new errors.InvalidElementStateError(lost);
    }
  }

  /**
   * Whether the value took the run. Some apps (Mac Catalyst apps such as WhatsApp) accept the accessibility call and ignore it,
   * and a password field takes it and shows no value: an empty field that stays empty is 'unseen', either of the two.
   */
  private async typedByValue(run: string, el: Element, id: string): Promise<'took' | 'unseen' | 'refused'> {
    const before = el.value ?? '';
    if (!(await el.typeText(run).then(() => true, () => false))) {
      return 'refused';
    }
    let after: string | undefined;
    for (const wait of VALUE_SETTLE_MS) {
      await new Promise((r) => setTimeout(r, wait));
      after = await this.tree.element(id).then((e) => e.value ?? '', () => undefined);
      if (after !== before) {
        return 'took';
      }
    }
    return before === '' && after === '' ? 'unseen' : 'refused';
  }

  async clear(id: string): Promise<void> {
    await (await this.tree.element(id)).setValue('');
  }

  async chord(keys: string): Promise<void> {
    const chord = parseChord(keys, this.platform.primaryModifier);
    refuseSystemChord(this.platform, [...this.state.keys, ...chord.held, chord.key]);
    await this.guard(true);
    await pressChord(this.sim, chord.key, chord.held);
  }

  async perform(actions: ActionSequence[]): Promise<void> {
    // A call that only releases keys or buttons must go through (ADR 0002), so the first press checks afresh instead.
    this.checkedAt = 0;
    await perform(this.context(), actions);
  }

  async release(): Promise<void> {
    await release(this.context());
  }

  private context(): ActionContext {
    let screens: Promise<Rect[]> | undefined;
    return {
      platform: this.platform,
      input: this.sim,
      state: this.state,
      guard: () => this.guard(),
      elementCenter: (id) => this.tree.visibleCenter(id),
      screens: () => (screens ??= this.platform.screens?.() ?? this.screen.desktop().then((d) => [d])),
    };
  }

  /** Brings the Session app back to the front when another app took it, so its menus and popovers open; best effort. In background mode the app stays where it is. */
  private async front(): Promise<boolean> {
    const app = this.target.app;
    if (this.background || await this.platform.isFrontmost(app)) {
      return true;
    }
    await this.platform.activate(app).catch(() => undefined);
    for (const wait of FRONT_WAIT_MS) {
      await new Promise((r) => setTimeout(r, wait));
      if (await this.platform.isFrontmost(app)) {
        await new Promise((r) => setTimeout(r, ACTIVATED_SETTLE_MS));
        return true;
      }
    }
    return false;
  }

  private async guard(always = false): Promise<void> {
    if (!always && Date.now() - this.checkedAt < GUARD_INTERVAL_MS) {
      return;
    }
    const app = this.target.app;
    if (!(await this.front())) {
      const front = await this.platform.frontmostName().catch(() => undefined);
      throw new errors.InvalidElementStateError(
        `${app.name} did not come to the front (${front ?? 'another window'} stays frontmost, for example a system alert), `
        + 'so keyboard and mouse input would reach that app. Close what holds the front, then try again.',
      );
    }
    this.checkedAt = Date.now();
  }
}

export type { ActionSequence };
