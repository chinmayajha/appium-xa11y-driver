import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, afterEach, before, describe, test } from 'node:test';
import { ELEMENT, Session, eventually, pngSize, rejectsWith } from './client';
import { fixturesFor } from './fixtures';

const URL = process.env.CONFORMANCE_URL ?? 'http://127.0.0.1:4723';
const fx = fixturesFor(process.env.CONFORMANCE_OS ?? 'mac');
const REFUSED = 'invalid element state';
const LEFT = '';
const ENTER = '';
const SHIFT = '';
const META = '';
const CTRL = '';
// The pointer and the order of the windows have no WebDriver call, so they are read only when this Client runs on the Host.
const ON_HOST = process.platform === 'darwin' && /\/\/(127\.0\.0\.1|localhost)[:/]/.test(URL);

interface HostState {
  front: number;
  pointer: [number, number];
  windows: Array<{ pid: number; X: number; Y: number; Width: number; Height: number }>;
}

const keys = (...values: string[]) => values.flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
const keyboard = (actions: unknown[]) => [{ type: 'key', id: 'keyboard', actions }];
const mouse = (actions: unknown[]) => [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }];
const press = (button = 0) => [{ type: 'pointerDown', button }, { type: 'pointerUp', button }];

describe('background mode', { skip: !fx.background && 'this Host OS has no background mode' }, () => {
  let cover: Session;
  let s: Session;
  let field: string;
  let coverPid: number;
  let appPid: number;
  let pointer: [number, number];
  const text = () => s.text(field);
  const host = () => JSON.parse(execFileSync(fx.background!.hostState[0], fx.background!.hostState.slice(1)).toString()) as HostState;
  const pidOf = async (session: Session) => (await session.execute<{ pid: number }>('xa11y: activeAppInfo')).pid;
  const front = async (session: Session) => (await session.execute<Array<{ pid: number; foreground: boolean }>>('xa11y: listApps')).filter((app) => app.foreground).map((app) => app.pid);
  const at = (x: number, y: number, origin: unknown = { [ELEMENT]: field }) => ({ type: 'pointerMove', duration: 0, x, y, origin });

  /** The app is behind: the cover app is frontmost, its window is above the window of the app and holds all of it, and the pointer is where it was. */
  async function assertBehind(when: string): Promise<void> {
    assert.deepEqual(await front(s), [coverPid], `${when}: the Frontmost app changed`);
    if (!ON_HOST) {
      return;
    }
    const now = host();
    assert.deepEqual(now.pointer, pointer, `${when}: the pointer moved`);
    const over = now.windows.findIndex((w) => w.pid === coverPid);
    const under = now.windows.findIndex((w) => w.pid === appPid);
    assert.ok(over >= 0 && under > over, `${when}: the window of the app is not under the window of the cover`);
    const [c, a] = [now.windows[over], now.windows[under]];
    assert.ok(c.X <= a.X && c.Y <= a.Y && c.X + c.Width >= a.X + a.Width && c.Y + c.Height >= a.Y + a.Height, `${when}: the cover does not hold the window of the app`);
  }

  before(async () => {
    cover = await Session.create(URL, { platformName: fx.platformName, 'appium:automationName': 'Xa11y', 'appium:app': fx.background!.cover });
    // CI desktops are small, and the menu bar and the Dock take a part of the screen.
    const desktop = await cover.call<{ width: number; height: number }>('GET', '/window/rect');
    const [width, height] = [Math.min(1000, desktop.width - 80), Math.min(720, desktop.height - 160)];
    await cover.call('POST', '/window/rect', { x: 40, y: 60, width, height });
    coverPid = await pidOf(cover);
    await eventually(() => front(cover), (pids) => pids.length === 1 && pids[0] === coverPid);
    // The window of the app stays under the cover only after one real click in the cover, as a person makes it (ADR 0010).
    await cover.actions(mouse([at(0, 0, { [ELEMENT]: await cover.find('xpath', '//window') }), ...press()]));
    s = await Session.create(URL, { platformName: fx.platformName, 'appium:automationName': 'Xa11y', 'appium:app': fx.editor.app, 'appium:background': true });
    await s.call('POST', '/timeouts', { implicit: 5000 });
    appPid = await pidOf(s);
    await s.call('POST', '/window/rect', { x: 100, y: 120, width: width - 120, height: height - 120 });
    field = await s.find('xpath', fx.editor.field);
    await s.clear(field);
    pointer = ON_HOST ? host().pointer : [0, 0];
    await assertBehind('after the session started');
  });

  afterEach(() => assertBehind('after the test'));

  after(async () => {
    await s?.clear(field).catch(() => undefined);
    await s?.delete();
    await cover?.delete();
  });

  test('the session and the Host status tell what background mode gives', async () => {
    assert.deepEqual(s.capabilities['xa11y:background'], { input: 'full', screenshots: true });
    const status = await (await fetch(`${URL}/xa11y/status`)).json() as { value: { background?: object } };
    assert.deepEqual(status.value.background, { input: 'full', screenshots: true });
  });

  test('send keys puts text into the app', async () => {
    await s.type(field, 'hello xa11y');
    await eventually(text, (v) => v === 'hello xa11y');
  });

  test('special keys of send keys reach the app', async () => {
    await s.clear(field);
    await s.type(field, `ab${LEFT}c${ENTER}d`);
    await eventually(text, (v) => v === 'ac\ndb');
  });

  test('a line break that ends the text arrives after the text', async () => {
    await s.clear(field);
    await s.type(field, 'one\ntwo\n');
    await eventually(text, (v) => v === 'one\ntwo\n');
  });

  test('keys with no element go to the app and not to the Frontmost app', async () => {
    await s.clear(field);
    const inCover = async () => Promise.all((await cover.findAll('xpath', "//*[@editable='true']")).map((el) => cover.text(el)));
    const shown = await inCover();
    assert.ok(shown.length, 'the cover app has no field that a key for the Frontmost app would change');
    await s.click(field);
    // A digit first, because TextEdit makes the first letter of a sentence a capital.
    await s.execute('xa11y: typeText', { text: '4 é✓ ' });
    await s.actions(keyboard(keys('7', 'k')));
    await eventually(text, (v) => v === '4 é✓ 7k');
    assert.deepEqual(await inCover(), shown, 'a key reached the cover app');
  });

  test('the text field has the focus after a click', async () => {
    await s.click(field);
    const focused = await s.active();
    assert.ok(fx.editor.roles.includes(await s.call<string>('GET', `/element/${focused}/name`)));
  });

  test('Shift with an arrow key extends the selection, and a chord with Ctrl moves the caret', async () => {
    await s.clear(field);
    await s.type(field, 'abc');
    await eventually(text, (v) => v === 'abc');
    await s.actions(keyboard([{ type: 'keyDown', value: SHIFT }, ...keys(LEFT), { type: 'keyUp', value: SHIFT }, ...keys('X')]));
    await eventually(text, (v) => v === 'abX');
    await s.execute('xa11y: chord', { keys: 'ctrl+a' });
    await s.execute('xa11y: typeText', { text: '1' });
    await eventually(text, (v) => v === '1abX');
    await s.execute('xa11y: chord', { keys: 'shift+1' });
    await eventually(text, (v) => v === '1!abX');
  });

  test('two clicks at one place are a double-click', async () => {
    await s.clear(field);
    await s.type(field, 'hello world');
    await eventually(text, (v) => v === 'hello world');
    const { width, height } = pngSize(await s.screenshot(field));
    await s.actions(mouse([at(14 - Math.floor(width / 2), 12 - Math.floor(height / 2)), ...press(), ...press()]));
    await s.execute('xa11y: typeText', { text: 'X' });
    await eventually(text, (v) => v.includes('X') && v.trim().length < 'hello world'.length);
  });

  test('wheel deltas scroll in their direction', async () => {
    await s.clear(field);
    await s.type(field, Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'));
    await eventually(text, (v) => v.endsWith('line 199'), 20000);
    const wheel = (deltaY: number) => s.actions([{ type: 'wheel', id: 'wheel', actions: [{ type: 'scroll', x: 0, y: 0, deltaX: 0, deltaY, origin: { [ELEMENT]: field } }] }]);
    const [bar] = await s.findAll('xpath', '//scroll_bar[@height > @width]');
    const view = async () => Number(await s.attribute(bar, 'value'));
    await wheel(-8000);
    const top = await eventually(view, (v) => v < 0.01);
    await wheel(600);
    await eventually(view, (v) => v > top);
  });

  test('a screenshot shows the app that is behind, at the size of the desktop', async () => {
    await s.clear(field);
    const desktop = await s.call<{ width: number; height: number }>('GET', '/window/rect');
    assert.deepEqual(pngSize(await s.screenshot()), { width: desktop.width, height: desktop.height });
    const empty = await s.screenshot(field);
    await s.type(field, 'pixels that a capture of the desktop does not show');
    await eventually(async () => (await s.screenshot(field)).equals(empty), (same) => !same);
  });

  test('a chord with Command is refused', async () => {
    await rejectsWith(s.execute('xa11y: chord', { keys: 'primary+a' }), REFUSED);
    await rejectsWith(s.execute('xa11y: chord', { keys: 'ctrl+cmd+a' }), REFUSED);
    await rejectsWith(s.actions(keyboard([{ type: 'keyDown', value: META }, ...keys('a')])), REFUSED);
    await s.releaseActions();
  });

  test('a drag is refused and sends no click', async () => {
    await s.clear(field);
    await s.type(field, '123456');
    await eventually(text, (v) => v === '123456');
    const { width, height } = pngSize(await s.screenshot(field));
    const start = at(14 - Math.floor(width / 2), 12 - Math.floor(height / 2));
    await rejectsWith(s.actions(mouse([start, { type: 'pointerDown', button: 0 }, at(40, 0), { type: 'pointerUp', button: 0 }])), REFUSED);
    await s.releaseActions();
    await s.execute('xa11y: typeText', { text: '7' });
    await eventually(text, (v) => v === '1234567');
  });

  test('a right-click, a click with Control and a press that opens a menu are refused', { skip: !fx.menuButton && 'no fixture has a menu button' }, async () => {
    await rejectsWith(s.actions(mouse([at(0, 0), ...press(2)])), REFUSED);
    await s.actions(keyboard([{ type: 'keyDown', value: CTRL }]));
    await rejectsWith(s.actions(mouse([at(0, 0), ...press()])), REFUSED);
    await s.releaseActions();
    await rejectsWith(s.click(await s.find('xpath', fx.menuButton!.xpath)), REFUSED);
  });

  test('a chord that locks or ends the Desktop session of the user is refused before the Command rule, in each order and on each path', async () => {
    for (const chord of ['ctrl+cmd+q', 'cmd+shift+q', 'shift+option+command+Q', 'cmd+alt+esc', 'q+ctrl+cmd', 'esc+option+cmd']) {
      await rejectsWith(s.execute('xa11y: chord', { keys: chord }), 'invalid argument');
    }
    const down = (...values: string[]) => keyboard(values.map((value) => ({ type: 'keyDown', value })));
    await rejectsWith(s.actions(down(CTRL, META, 'q')), 'invalid argument');
    await rejectsWith(s.actions(down('Q', SHIFT, META)), 'invalid argument');
    await s.actions(down(CTRL));
    await rejectsWith(s.execute('xa11y: chord', { keys: 'cmd+q' }), 'invalid argument');
    await s.releaseActions();
  });

  test('the commands that bring an app to the front are refused or keep the app behind', async () => {
    await rejectsWith(s.execute('xa11y: focusWindow'), 'unsupported operation');
    await rejectsWith(s.execute('xa11y: switchApp'), 'invalid argument');
    await s.activateApp(fx.editor.app);
    assert.equal(await pidOf(s), appPid);
  });

  test('a background session needs an app', async () => {
    await rejectsWith(Session.create(URL, { platformName: fx.platformName, 'appium:automationName': 'Xa11y', 'appium:background': true }), 'invalid argument');
  });
});
