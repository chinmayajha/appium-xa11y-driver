import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import xpath from 'xpath';
import { ELEMENT, Session, WebDriverError, eventually, pngSize, rejectsWith } from './client';
import { fixturesFor } from './fixtures';

const URL = process.env.CONFORMANCE_URL ?? 'http://127.0.0.1:4723';
const fx = fixturesFor(process.env.CONFORMANCE_OS ?? 'mac');
const CONTRACT = ['type', 'name', 'value', 'label', 'id', 'enabled', 'visible', 'focused', 'selected', 'checked',
  'clickable', 'checkable', 'editable', 'scrollable'];
const BOUNDS = ['x', 'y', 'width', 'height'];

async function open(app: string, extra: Record<string, unknown> = {}): Promise<Session> {
  const started = Date.now();
  const s = await Session.create(URL, { platformName: fx.platformName, 'appium:automationName': 'Xa11y', 'appium:app': app, ...extra });
  console.log(`# session for ${app} in ${Date.now() - started} ms`);
  await s.call('POST', '/timeouts', { implicit: 5000 });
  return s;
}

const keys = (...values: string[]) => values.flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
const keyboard = (actions: unknown[]) => [{ type: 'key', id: 'keyboard', actions }];

function center(r: { x: number; y: number; width: number; height: number }) {
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
}

async function pointerClick(s: Session, at: { x: number; y: number }): Promise<void> {
  await s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
    { type: 'pointerMove', duration: 0, x: at.x, y: at.y, origin: 'viewport' },
    { type: 'pointerDown', button: 0 },
    { type: 'pointerUp', button: 0 },
  ] }]);
}

describe('editor', () => {
  let s: Session;
  let field: string;
  const text = () => s.text(field);

  before(async () => {
    s = await open(fx.editor.app);
    field = await s.find('xpath', fx.editor.field);
    await s.clear(field);
  });

  after(async () => {
    await s.clear(field).catch(() => undefined);
    await s.delete();
  });

  test('page source follows the contract', async () => {
    const doc = new DOMParser().parseFromString(await s.source(), 'text/xml');
    const all = Array.from(doc.getElementsByTagName('*')) as XmlElement[];
    assert.ok(all.length > 3);
    for (const el of all) {
      for (const name of CONTRACT) {
        assert.ok(el.hasAttribute(name), `<${el.tagName}> has no ${name}`);
      }
      const hasBounds = BOUNDS.map((b) => el.hasAttribute(b));
      assert.ok(hasBounds.every(Boolean) || !hasBounds.some(Boolean), `<${el.tagName}> has part of its bounds`);
      if (!hasBounds[0]) {
        assert.equal(el.getAttribute('visible'), 'false', `<${el.tagName}> has no bounds but is visible`);
      }
    }
    assert.ok(all.some((el) => fx.editor.roles.includes(el.tagName)));
  });

  test('sets and reads text', async () => {
    await s.type(field, 'hello xa11y');
    await eventually(text, (v) => v === 'hello xa11y');
  });

  test('the text field is editable and focused after a click', async () => {
    await s.click(field);
    assert.equal(await s.attribute(field, 'editable'), 'true');
    const focused = await s.active();
    assert.ok(fx.editor.roles.includes(await s.call<string>('GET', `/element/${focused}/name`)));
  });

  test('types special keys', async () => {
    await s.clear(field);
    await s.type(field, 'abcd');
    await eventually(text, (v) => v.replace(/\r\n/g, '\n') === 'ac\nd');
  });

  test('a line break that ends the text arrives after the text', async () => {
    await s.clear(field);
    await s.type(field, 'one\ntwo\n');
    await eventually(text, (v) => v.replace(/\r\n/g, '\n') === 'one\ntwo\n');
  });

  test('a handle does not move to a different element when the tree changes', { skip: !fx.editor.siblingBefore && 'no fixture inserts a sibling' }, async () => {
    const toggle = { keys: fx.editor.siblingBefore };
    await s.clear(field);
    const before = await s.source();
    await s.execute('xa11y: chord', toggle);
    await eventually(() => s.source(), (src) => src !== before);
    const outcome = await s.type(field, 'x').then(() => 'typed', (e: { code?: string }) => e.code);
    await s.execute('xa11y: chord', toggle);
    field = await s.find('xpath', fx.editor.field);
    assert.equal(await text(), outcome === 'typed' ? 'x' : '', `outcome: ${outcome}`);
    assert.ok(outcome === 'typed' || outcome === 'stale element reference', `outcome: ${outcome}`);
  });

  // Digits, because macOS capitalizes a letter that starts a sentence when the next chord changes the selection.
  test('a primary+a chord selects all', async () => {
    await s.clear(field);
    await s.type(field, 'replace me');
    await eventually(text, (v) => v === 'replace me');
    await s.execute('xa11y: chord', { keys: 'primary+a' });
    await s.actions(keyboard(keys('1')));
    await eventually(text, (v) => v === '1');
    await s.actions(keyboard([{ type: 'keyDown', value: fx.primary }, ...keys('a'), { type: 'keyUp', value: fx.primary }, ...keys('2', '3', '4')]));
    await eventually(text, (v) => v === '234');
    await s.execute('xa11y: chord', { keys: fx.editor.lineStart });
    await s.execute('xa11y: typeText', { text: '5' });
    await eventually(text, (v) => v === '5234');
  });

  test('wheel deltas scroll in their direction', async () => {
    await s.clear(field);
    await s.type(field, Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'));
    await eventually(text, (v) => v.endsWith('line 199'), 20000);
    const wheel = (deltaY: number) => s.actions([{ type: 'wheel', id: 'wheel', actions: [
      { type: 'scroll', x: 0, y: 0, deltaX: 0, deltaY, origin: { [ELEMENT]: field } },
    ] }]);
    const [bar] = await s.findAll('xpath', '//scroll_bar[@height > @width]');
    assert.ok(bar, 'the editor has no vertical scroll bar to read the scroll position from');
    const view = () => s.attribute(bar, 'value');
    const settled = async (check: (v: unknown) => boolean) => {
      let last = await view();
      let since = Date.now();
      return eventually(async () => {
        const v = await view();
        if (v !== last) {
          [last, since] = [v, Date.now()];
        }
        return Date.now() - since >= 300 && check(v) ? v : undefined;
      }, (v) => v !== undefined, 8000);
    };
    await wheel(-8000);
    const top = await settled(() => true);
    await wheel(600);
    const down = await settled((v) => v !== top);
    await wheel(-600);
    const up = await settled((v) => v !== down);
    assert.ok(Number(top) < Number(down) && Number(up) < Number(down), `scroll bar went ${top} → ${down} → ${up}`);
  });

  test('releasing actions lets go of a held Shift', async () => {
    await s.clear(field);
    await s.actions(keyboard([{ type: 'keyDown', value: '\uE008' }]));
    await s.releaseActions();
    await s.actions(keyboard(keys('a')));
    await eventually(text, (v) => v === 'a');
  });

  test('a drag across the text field selects its text', async () => {
    await s.clear(field);
    await s.type(field, 'hello world');
    await eventually(text, (v) => v === 'hello world');
    const { width, height } = pngSize(await s.screenshot(field));
    const origin = { [ELEMENT]: field };
    const began = Date.now();
    await s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 0, x: 3 - Math.floor(width / 2), y: 3 - Math.floor(height / 2), origin },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 300, x: Math.floor(width / 2) - 3, y: Math.floor(height / 2) - 3, origin },
      { type: 'pointerUp', button: 0 },
    ] }]);
    const took = Date.now() - began;
    assert.ok(took < 3000, `the drag took ${took} ms`);
    await s.execute('xa11y: typeText', { text: 'X' });
    await eventually(text, (v) => v.trim() === 'X');
  });

  test('a key source keeps its tick against a pointer source that clicks', async () => {
    await s.clear(field);
    await s.type(field, 'hello world');
    await eventually(text, (v) => v === 'hello world');
    const { width, height } = pngSize(await s.screenshot(field));
    const origin = { [ELEMENT]: field };
    await s.actions([
      { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        // GTK 3 does not count a click that comes soon after a press at another place, such as the end of a drag.
        { type: 'pause', duration: 1000 },
        { type: 'pointerMove', duration: 0, x: 3 - Math.floor(width / 2), y: 12 - Math.floor(height / 2), origin },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
        { type: 'pause', duration: 600 },
        { type: 'pointerMove', duration: 0, x: Math.floor(width / 2) - 40, y: 12 - Math.floor(height / 2), origin },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
      ] },
      { type: 'key', id: 'keyboard', actions: [
        { type: 'pause' }, { type: 'pause' }, { type: 'pause' }, { type: 'pause' }, { type: 'pause' },
        { type: 'keyDown', value: '\uE008' },
        { type: 'pause' }, { type: 'pause' },
        { type: 'keyUp', value: '\uE008' },
      ] },
    ]);
    await s.execute('xa11y: typeText', { text: 'X' });
    await eventually(text, (v) => v.trim() === 'X');
  });

  test('two clicks at one place are a double-click', async () => {
    await s.clear(field);
    await s.type(field, 'hello world');
    await eventually(text, (v) => v === 'hello world');
    const { width, height } = pngSize(await s.screenshot(field));
    const click = [{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }];
    await s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      // GTK 3 does not count a double-click that comes soon after a press at another place, such as the end of a drag.
      { type: 'pause', duration: 1000 },
      { type: 'pointerMove', duration: 0, x: 14 - Math.floor(width / 2), y: 12 - Math.floor(height / 2), origin: { [ELEMENT]: field } },
      ...click, ...click,
    ] }]);
    await s.execute('xa11y: typeText', { text: 'X' });
    await eventually(text, (v) => v.includes('X') && v.trim().length < 'hello world'.length);
  });

  test('a click with Shift held extends the selection', async () => {
    await s.clear(field);
    await s.type(field, 'hello world');
    await eventually(text, (v) => v === 'hello world');
    const { width, height } = pngSize(await s.screenshot(field));
    const clickAt = (x: number) => s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pause', duration: 1000 },
      { type: 'pointerMove', duration: 0, x: x - Math.floor(width / 2), y: 12 - Math.floor(height / 2), origin: { [ELEMENT]: field } },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerUp', button: 0 },
    ] }]);
    await clickAt(3);
    await s.actions(keyboard([{ type: 'keyDown', value: '\uE008' }]));
    await clickAt(width - 40);
    await s.actions(keyboard([{ type: 'keyUp', value: '\uE008' }]));
    await s.execute('xa11y: typeText', { text: 'X' });
    await eventually(text, (v) => v === 'X');
  });

  test('raw input brings the Session app to the front and never reaches the app that was in front', async () => {
    await s.clear(field);
    const editor = await s.execute<{ pid: number }>('xa11y: activeAppInfo');
    const calculator = await s.execute<{ pid: number }>('xa11y: launch', { app: fx.calculator.app });
    const texts = async () => [...(await s.source()).matchAll(/\b(?:name|value|label)="([^"]*)"/g)].map((m) => m[1]).sort().join('|');
    const shown = await texts();
    await s.execute('xa11y: switchApp', { pid: editor.pid });
    field = await s.find('xpath', fx.editor.field);
    await s.actions(keyboard(keys('7')));
    await eventually(text, (v) => v === '7');
    await s.execute('xa11y: switchApp', { pid: calculator.pid });
    assert.equal(await texts(), shown, 'a key reached the Calculator');
    await s.terminateApp(fx.calculator.app);
    await s.execute('xa11y: switchApp', { pid: editor.pid });
    field = await s.find('xpath', fx.editor.field);
    await s.clear(field);
    await s.execute('xa11y: focusWindow');
    await eventually(async () => s.actions(keyboard(keys('o', 'k'))).then(() => true, () => false), Boolean);
    await eventually(text, (v) => v === 'ok');
  });
});

describe('calculator', () => {
  let s: Session;
  const button = (k: keyof typeof fx.calculator.buttons) => s.find('xpath', fx.calculator.buttons[k]);
  const shows = (n: string) => eventually(() => s.source(), (src) => new RegExp(`\\b(name|value|label)="${n}"`).test(src));

  before(async () => {
    s = await open(fx.calculator.app);
    // CI desktops are small, and the Dock or a taskbar covers the bottom of the screen.
    await s.call('POST', '/window/rect', { x: 40, y: 60, width: null, height: null });
  });

  after(async () => {
    await s.delete().catch(() => undefined);
  });

  test('finds by every strategy', async () => {
    const seven = await button('7');
    const role = await s.call<string>('GET', `/element/${seven}/name`);
    assert.equal(role, 'button');
    assert.ok((await s.findAll('class name', 'button')).length >= 10);
    const name = (await s.attribute(seven, 'name'))!;
    assert.deepEqual(await s.rect(await s.find('name', name)), await s.rect(seven));
    assert.deepEqual(await s.rect(await s.find('accessibility id', fx.calculator.stableId?.id ?? name)), await s.rect(seven));
    assert.equal(await s.property(seven, 'name'), name);
    assert.deepEqual(await s.rect(await s.find('-xa11y selector', `button[name="${name}"]`)), await s.rect(seven));
    assert.equal(await s.attribute(seven, 'no-such-attribute'), null);
    if (fx.calculator.stableId) {
      assert.equal(await s.attribute(await s.find('id', fx.calculator.stableId.id), 'name'), fx.calculator.stableId.name);
    }
    await rejectsWith(s.find('xpath', "//button[@name='no such button']"), 'no such element');
  });

  test('displayed and enabled report a visible button', async () => {
    const seven = await button('7');
    assert.equal(await s.displayed(seven), true);
    assert.equal(await s.enabled(seven), true);
  });

  test('finds inside an element', async () => {
    const win = await s.find('xpath', '//window');
    const inside = await s.find('xpath', fx.calculator.buttons['7'].replace(/^\/\//, './/'), win);
    assert.deepEqual(await s.rect(inside), await s.rect(await button('7')));
    assert.ok((await s.findAll('class name', 'button', win)).length >= 10);
    assert.deepEqual(await s.findAll('xpath', 'self::window', win), []);
  });

  test('an invalid xpath is an invalid selector', async () => {
    await rejectsWith(s.find('xpath', '//button[@'), 'invalid selector');
  });

  test('only xa11y execute methods exist', async () => {
    await rejectsWith(s.execute('mobile: shell', {}), 'unknown method');
  });

  test('lists the windows of the Session app', async () => {
    const windows = await s.execute<Array<{ name: string }>>('xa11y: listWindows');
    assert.ok(windows.some((w) => w.name), JSON.stringify(windows));
  });

  test('page source bounds equal the element rect', async () => {
    const doc = new DOMParser().parseFromString(await s.source(), 'text/xml');
    const [node] = xpath.select(fx.calculator.buttons['7'], doc as unknown as Node) as unknown as XmlElement[];
    assert.ok(node, 'button 7 is not in the page source');
    const r = await s.rect(await button('7'));
    for (const b of BOUNDS) {
      assert.ok(Math.abs(Number(node.getAttribute(b)) - r[b as keyof typeof r]) <= 1, `${b}: ${node.getAttribute(b)} vs ${r[b as keyof typeof r]}`);
    }
  });

  test('buttons are clickable', async () => {
    assert.equal(await s.attribute(await button('7'), 'clickable'), 'true');
  });

  test('Linux elements have no Stable id', { skip: process.env.CONFORMANCE_OS !== 'linux' && 'Linux only' }, async () => {
    const doc = new DOMParser().parseFromString(await s.source(), 'text/xml');
    const ids = (Array.from(doc.getElementsByTagName('*')) as XmlElement[]).map((el) => el.getAttribute('id'));
    assert.ok(ids.every((id) => id === ''), JSON.stringify(ids.filter((id) => id !== '').slice(0, 5)));
  });

  test('accessibility clicks press buttons', async () => {
    for (const k of ['C', '7', '+', '5', '='] as const) {
      await s.click(await button(k));
    }
    await shows('12');
  });

  test('pointer clicks land on the element rect in Desktop coordinates', async () => {
    for (const k of ['C', '7', '5'] as const) {
      await s.click(await button(k));
    }
    await shows('75');
    const plus = center(await s.rect(await button('+')));
    const five = await button('5');
    const from = center(await s.rect(five));
    const to = center(await s.rect(await button('=')));
    const click = [{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }];
    await s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 0, ...plus, origin: 'viewport' }, ...click,
      { type: 'pointerMove', duration: 0, x: 0, y: 0, origin: { [ELEMENT]: five } }, ...click,
      { type: 'pointerMove', duration: 0, x: to.x - from.x, y: to.y - from.y, origin: 'pointer' }, ...click,
    ] }]);
    await shows('80');
    await rejectsWith(pointerClick(s, { x: -100000, y: -100000 }), 'move target out of bounds');
    await rejectsWith(s.actions([{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: 0, y: 0, origin: 'sideways' }] }]), 'invalid argument');
  });

  test('a press held over a pause clicks at the pointer, for a mouse and a touch pointer', async () => {
    const press = (pointerType: string, at: { x: number; y: number }) => s.actions([{ type: 'pointer', id: pointerType, parameters: { pointerType }, actions: [
      { type: 'pointerMove', duration: 0, ...at, origin: 'viewport' },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 },
    ] }]);
    // An Accessibility click on GTK 4 can run after Raw input that comes later, so the clear is Raw input too.
    await press('mouse', center(await s.rect(await button('C'))));
    const seven = center(await s.rect(await button('7')));
    for (const pointerType of ['mouse', 'touch']) {
      await press(pointerType, seven);
    }
    await shows('77');
  });

  test('an unknown action type is an invalid argument', async () => {
    await rejectsWith(s.actions([{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerWiggle' }] }]), 'invalid argument');
    await rejectsWith(s.actions([{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerCancel' }] }]), 'unsupported operation');
  });

  test('a negative duration is an invalid argument, and no action of the call runs', async () => {
    await s.click(await button('C'));
    await s.click(await button('7'));
    const five = await button('5');
    for (const late of [{ type: 'pointerMove', duration: -1, x: 0, y: 0, origin: { [ELEMENT]: five } }, { type: 'pause', duration: -1 }]) {
      await rejectsWith(s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', duration: 0, x: 0, y: 0, origin: { [ELEMENT]: five } },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
        late,
      ] }]), 'invalid argument');
    }
    await new Promise((r) => setTimeout(r, 500));
    await shows('7');
  });

  test('a pointer move takes its duration and ends on its target', async () => {
    await s.click(await button('C'));
    await s.click(await button('7'));
    const start = center(await s.rect(await button('+')));
    const five = await button('5');
    const move = async (duration: number) => {
      const began = Date.now();
      await s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', duration: 0, ...start, origin: 'viewport' },
        { type: 'pointerMove', duration, x: 0, y: 0, origin: { [ELEMENT]: five } },
      ] }]);
      return Date.now() - began;
    };
    await move(0);
    const quick = await move(0);
    const paced = await move(300);
    await s.actions([{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerDown', button: 0 },
      { type: 'pointerUp', button: 0 },
    ] }]);
    assert.ok(paced - quick >= 250, `the move took ${paced} ms with a duration of 300 and ${quick} ms with 0`);
    await shows('75');
  });

  test('moving the window moves its elements by the same amount', async () => {
    const before = await s.rect(await button('7'));
    const win = await s.call<{ x: number; y: number; width: number; height: number }>('POST', '/window/rect', { x: null, y: null, width: null, height: null });
    const moved = await s.call<{ x: number; y: number }>('POST', '/window/rect', { ...win, x: win.x + 40, y: win.y + 30 });
    const dx = moved.x - win.x;
    const dy = moved.y - win.y;
    assert.ok(dx !== 0 || dy !== 0, `the window did not move from ${JSON.stringify(win)}`);
    assert.deepEqual(await s.call('POST', '/window/rect', moved), moved, 'setting the rect that the window has does not change it');
    await eventually(async () => s.rect(await button('7')), (r) => r.x === before.x + dx && r.y === before.y + dy);
  });

  test('screenshots use Desktop coordinates', async () => {
    const desktop = await s.call<{ width: number; height: number }>('GET', '/window/rect');
    assert.deepEqual(pngSize(await s.screenshot()), { width: desktop.width, height: desktop.height });
    const seven = await button('7');
    const r = await s.rect(seven);
    const shot = pngSize(await s.screenshot(seven));
    assert.ok(Math.abs(shot.width - r.width) <= 1 && Math.abs(shot.height - r.height) <= 1, `${JSON.stringify(shot)} vs ${JSON.stringify(r)}`);
    assert.notDeepEqual(await s.screenshot(seven), await s.screenshot(await button('5')));
  });

  test('a closed window makes its elements stale', async () => {
    const seven = await button('7');
    await s.execute('xa11y: closeWindow');
    await eventually(() => s.click(seven).then(() => 'clicked', (e: { code?: string }) => e.code), (c) => c === 'stale element reference');
  });
});

describe('app lifecycle', () => {
  let s: Session;

  before(async () => {
    s = await open(fx.calculator.app);
  });

  after(async () => {
    await s.delete().catch(() => undefined);
  });

  test('activating the running app keeps the same process', async () => {
    const before = await s.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
    await s.activateApp(fx.calculator.app);
    await s.activateApp(fx.calculator.app);
    const after = await s.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
    assert.equal(after.pid, before.pid);
    const apps = await s.execute<Array<{ name: string }>>('xa11y: listApps');
    assert.equal(apps.filter((a) => a.name === before.name).length, 1);
  });

  test('activating an app that does not run launches it', async () => {
    const calculator = await s.execute<{ pid: number }>('xa11y: activeAppInfo');
    assert.equal(await s.terminateApp(fx.calculator.app), true);
    await s.activateApp(fx.calculator.app);
    const again = await s.execute<{ pid: number }>('xa11y: activeAppInfo');
    assert.notEqual(again.pid, calculator.pid);
    assert.ok(await s.find('xpath', fx.calculator.buttons['7']));
  });

  test('terminating another app id leaves the Session app running', async () => {
    assert.equal(await s.terminateApp('no.such.app'), false);
    assert.ok(await s.find('xpath', fx.calculator.buttons['7']));
  });

  test('terminateApp stops a running app and gives true', async () => {
    const calculator = await s.execute<{ pid: number }>('xa11y: activeAppInfo');
    const editor = await s.execute<{ pid: number }>('xa11y: launch', { app: fx.editor.app });
    await s.execute('xa11y: switchApp', { pid: calculator.pid });
    assert.equal(await s.terminateApp(fx.editor.app), true);
    const running = async () => (await s.execute<Array<{ pid: number }>>('xa11y: listApps')).some((a) => a.pid === editor.pid);
    await eventually(running, (v) => !v, 5000);
  });

  test('named window calls find the window by name', async () => {
    const [win] = await s.execute<Array<{ name: string }>>('xa11y: listWindows');
    await s.execute('xa11y: focusWindow', { name: win.name });
    await rejectsWith(s.execute('xa11y: focusWindow', { name: 'no such window' }), 'no such window');
    await rejectsWith(s.execute('xa11y: closeWindow', { name: 'no such window' }), 'no such window');
  });
});

describe('app arguments', { skip: !fx.arguments && 'no fixture app shows its arguments' }, () => {
  test('the app starts with its arguments', async () => {
    const { app, args, shows } = fx.arguments!;
    const s = await open(app, { 'appium:appArguments': args });
    try {
      const shown = shows.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      await eventually(() => s.source(), (src) => new RegExp(`\\b(name|value|label)="${shown}"`).test(src));
    } finally {
      await s.delete();
    }
  });
});

describe('menu button', { skip: !fx.menuButton && 'no fixture menu button on this OS' }, () => {
  test('a button that opens a menu is not editable', async () => {
    const s = await open(fx.menuButton!.app);
    try {
      const button = await s.find('xpath', fx.menuButton!.xpath);
      assert.equal(await s.attribute(button, 'editable'), 'false');
      assert.equal(await s.attribute(button, 'clickable'), 'true');
    } finally {
      await s.delete();
    }
  });
});

describe('app by name', { skip: !fx.calculatorName && 'the app id is the name of the app on this Host OS' }, () => {
  test('appium:app takes the name of an installed app', async () => {
    const s = await open(fx.calculatorName!);
    try {
      assert.ok(await s.find('xpath', fx.calculator.buttons[7]));
    } finally {
      await s.delete();
    }
  });
});

describe('session clean-up', () => {
  const attach = (name: string) => Session.create(URL, { platformName: fx.platformName, 'appium:automationName': 'Xa11y', 'appium:appName': name, 'appium:launchTimeout': 500 });

  test('a session with terminateOnDelete false leaves its app running for an appName attach', async () => {
    const s = await open(fx.calculator.app, { 'appium:terminateOnDelete': false });
    const app = await s.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
    await s.delete();
    const again = await attach(app.name);
    try {
      assert.equal((await again.execute<{ pid: number }>('xa11y: activeAppInfo')).pid, app.pid);
      assert.equal(await again.terminateApp(fx.calculator.app), true);
    } finally {
      await again.delete();
    }
  });

  test('deleting the session ends the app it launched', async () => {
    const s = await open(fx.calculator.app);
    const app = await s.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
    await (await attach(app.name)).delete();
    await s.delete();
    const deadline = Date.now() + 5000;
    let ended = false;
    while (!ended && Date.now() < deadline) {
      ended = await attach(app.name).then(async (again) => {
        await again.delete();
        return false;
      }, (e: Error) => /session not created/.test(e.message));
    }
    assert.ok(ended, `${app.name} still runs after the session ended`);
  });

  test('a start that hands off to a running instance restarts the app', { skip: process.env.CONFORMANCE_OS !== 'linux' && 'Linux only' }, async () => {
    const first = await open(fx.editor.app, { 'appium:terminateOnDelete': false });
    const before = await first.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
    await first.delete();
    const started = Date.now();
    const s = await open(fx.editor.app);
    try {
      assert.ok(Date.now() - started < 10000, `the session took ${Date.now() - started} ms`);
      const app = await s.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
      assert.notEqual(app.pid, before.pid);
      await eventually(async () => (await s.execute<Array<{ name: string }>>('xa11y: listApps')).filter((a) => a.name === app.name).length, (n) => n === 1);
    } finally {
      await s.delete();
    }
    const stopped = () => attach(before.name).then(async (again) => {
      await again.delete();
      return false;
    }, () => true);
    await eventually(stopped, Boolean, 5000);
  });

  test('a start that fails while the app runs leaves the running app alone', { skip: process.env.CONFORMANCE_OS !== 'linux' && 'Linux only' }, async () => {
    const first = await open(fx.editor.app, { 'appium:terminateOnDelete': false });
    const before = await first.execute<{ pid: number; name: string }>('xa11y: activeAppInfo');
    await first.delete();
    const outcome = await open(fx.editor.app, { 'appium:appArguments': ['--no-such-option'] }).then(async (made) => {
      await made.delete();
      return 'a session';
    }, (e: { code?: string }) => e.code);
    assert.equal(outcome, 'session not created');
    const again = await attach(before.name);
    try {
      assert.equal((await again.execute<{ pid: number }>('xa11y: activeAppInfo')).pid, before.pid);
    } finally {
      await again.terminateApp(fx.editor.app);
      await again.delete();
    }
  });

  test('a wrapper that starts the app and exits gives a session on the app', { skip: process.env.CONFORMANCE_OS !== 'linux' && 'Linux only' }, async () => {
    const s = await open('/bin/sh', { 'appium:appArguments': ['-c', `${fx.calculator.app} &`] });
    let name: string;
    try {
      ({ name } = await s.execute<{ name: string }>('xa11y: activeAppInfo'));
      assert.ok(await s.find('xpath', fx.calculator.buttons['7']));
    } finally {
      await s.delete();
    }
    const stopped = () => attach(name).then(async (again) => {
      await again.delete();
      return false;
    }, () => true);
    await eventually(stopped, Boolean, 5000);
  });
});

describe('attach', () => {
  test('a session with no app attaches to the frontmost app', async () => {
    const s = await open(fx.editor.app);
    try {
      const editor = await s.execute<{ pid: number }>('xa11y: activeAppInfo');
      const front = await Session.create(URL, { platformName: fx.platformName, 'appium:automationName': 'Xa11y' });
      try {
        assert.equal((await front.execute<{ pid: number }>('xa11y: activeAppInfo')).pid, editor.pid);
      } finally {
        await front.delete();
      }
    } finally {
      await s.delete();
    }
  });
});

describe('host status', () => {
  test('GET /xa11y/status gives the Host OS without a session, with its permissions on macOS and its readiness on Linux', async () => {
    const res = await fetch(`${URL}/xa11y/status`);
    assert.equal(res.status, 200);
    const { value } = await res.json() as { value: Record<string, unknown> };
    assert.equal(value.platformName, fx.platformName);
    if (fx.platformName === 'Mac') {
      assert.deepEqual([value.accessibility, value.screenRecording, value.next], [true, true, undefined]);
    }
    if (fx.platformName === 'Linux') {
      const checks = value.checks as Array<{ name: string; ok: boolean }>;
      assert.ok(checks.length > 0);
      assert.deepEqual([checks.filter((c) => !c.ok), value.next], [[], undefined]);
    }
  });
});

describe('session errors', () => {
  test('a failed command with failureArtifacts still gives its own error', async () => {
    const s = await open(fx.editor.app, { 'appium:failureArtifacts': '/tmp/appium-xa11y-artifacts' });
    try {
      await s.call('POST', '/timeouts', { implicit: 0 });
      await rejectsWith(s.find('xpath', "//button[@name='no such button']"), 'no such element');
    } finally {
      await s.delete();
    }
  });

  test('a session for a different OS fails and names the Host OS', async () => {
    const other = fx.platformName === 'Linux' ? 'Windows' : 'Linux';
    const result = await open(fx.editor.app, { platformName: other }).catch((e: unknown) => e);
    if (result instanceof Session) {
      await result.delete();
    }
    assert.ok(result instanceof WebDriverError && result.code === 'session not created', `the session started: ${result}`);
    assert.ok(result.message.includes(fx.platformName) && result.message.includes(other), result.message);
  });

  test('a bad app path fails the session and Appium keeps running', async () => {
    const codes = fx.platformName === 'Mac' ? ['session not created', 'invalid argument'] : ['session not created'];
    await assert.rejects(open('/nonexistent/app-xa11y-test'), (e: unknown) => codes.includes((e as { code?: string }).code ?? ''));
    const s = await open(fx.editor.app);
    await s.delete();
  });
});

describe('check box', { skip: !fx.checkBox && 'no fixture check box on this OS' }, () => {
  let s: Session;

  before(async () => {
    s = await open(fx.checkBox!.app);
  });

  after(async () => {
    await s.delete();
  });

  test('a click toggles the checked state', async () => {
    const box = await s.find('xpath', fx.checkBox!.xpath);
    const was = await s.selected(box);
    await s.click(box);
    await eventually(() => s.selected(box), (v) => v === !was);
    assert.equal(await s.attribute(box, 'checked'), String(!was));
    await s.click(box);
    await eventually(() => s.selected(box), (v) => v === was);
  });
});

describe('table', { skip: !fx.table && 'no fixture table on this OS' }, () => {
  const table = fx.table!;
  let s: Session;
  const rows = async () => (xpath.select(table.rows, new DOMParser().parseFromString(await s.source(), 'text/xml') as unknown as Node) as unknown[]).length;

  before(async () => {
    s = await open(table.app);
    await eventually(rows, (n) => n > 0, 20000);
  });

  after(async () => {
    await s.terminateApp(table.newRow).catch(() => undefined);
    await s.delete();
  });

  test('a handle in a table stays on its element while rows come and go', async () => {
    const header = await s.find('xpath', table.headers[0]);
    const name = await s.attribute(header, 'name');
    const count = await rows();
    await s.execute('xa11y: launch', { app: table.newRow });
    await s.activateApp(table.app);
    const more = await eventually(rows, (n) => n !== count, 20000);
    assert.equal(await s.attribute(header, 'name'), name);
    assert.ok((await s.rect(header)).width > 0);
    await s.terminateApp(table.newRow);
    await eventually(rows, (n) => n !== more, 20000);
    assert.equal(await s.attribute(header, 'name'), name);
    assert.ok((await s.rect(header)).width > 0);
  });

  test('a handle in a table header stays on its element after a tab changes the columns', async () => {
    const header = await s.find('xpath', table.headers[1]);
    const name = await s.attribute(header, 'name');
    for (const tab of table.tabs) {
      await s.click(await s.find('xpath', tab));
      await eventually(async () => s.selected(await s.find('xpath', tab)), Boolean);
      assert.equal(await s.attribute(header, 'name'), name);
      assert.ok((await s.rect(header)).width > 0);
    }
  });
});
