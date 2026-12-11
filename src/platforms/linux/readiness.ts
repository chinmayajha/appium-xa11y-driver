import { constants, existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { Check, Readiness } from '../platform';
import { Bus } from './dbus';
import { swayTree } from './sway';
import { WAYLAND_SESSION } from './wayland';
import { serverAnswers } from './x11';

const IN_SESSION = 'Start Appium inside the Desktop session (see hosts/linux/setup.sh)';
const UINPUT = '/dev/uinput';
const CONNECT_TIMEOUT_MS = 1000;
const GNOME_SHELL = 'org.gnome.Shell';
const PERMISSION_STORE = 'org.freedesktop.impl.portal.PermissionStore';
const PERMISSION_STORE_PATH = '/org/freedesktop/impl/portal/PermissionStore';
const GRANT_SCREENSHOTS = `gdbus call --session --dest ${PERMISSION_STORE} --object-path ${PERMISSION_STORE_PATH} --method ${PERMISSION_STORE}.SetPermission screenshot true screenshot "" "['yes']"`;

const check = (name: string, ok: boolean, next: string): Check => (ok ? { name, ok } : { name, ok, next });
const works = (probe: Promise<unknown>) => probe.then(() => true, () => false);

async function writable(file: string): Promise<boolean> {
  return works(access(file, constants.W_OK));
}

/** Whether a server accepts connections on the socket; its file can stay after the server stops. */
function listens(socketPath: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection(socketPath);
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function accessibilityBus(session: Bus): Promise<void> {
  const address = (await session.call('org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus', 'GetAddress')).str();
  (await Bus.connect(address)).close();
}

/** Whether the screenshot portal has the stored answer `yes` for apps outside a sandbox; without it GNOME asks the user at the first capture. */
async function screenshotsGranted(session: Bus): Promise<boolean> {
  const reply = await session.call(PERMISSION_STORE, PERMISSION_STORE_PATH, PERMISSION_STORE, 'Lookup', [{ s: 'screenshot' }, { s: 'screenshot' }]);
  const length = reply.i32();
  reply.struct();
  const end = reply.offset + length;
  while (reply.offset < end) {
    reply.struct();
    const app = reply.str();
    const answersEnd = reply.i32() + reply.offset;
    const answers: string[] = [];
    while (reply.offset < answersEnd) {
      answers.push(reply.str());
    }
    if (app === '' && answers.includes('yes')) {
      return true;
    }
  }
  return false;
}

async function overviewOpen(session: Bus): Promise<boolean> {
  const reply = await session.call(GNOME_SHELL, '/org/gnome/Shell', 'org.freedesktop.DBus.Properties', 'Get', [{ s: GNOME_SHELL }, { s: 'OverviewActive' }]);
  reply.sig();
  return reply.i32() !== 0;
}

async function swayChecks(): Promise<Check[]> {
  const socket = process.env.SWAYSOCK;
  return [
    check('swaySocket', Boolean(socket) && await works(swayTree(socket ?? '')),
      'Start Appium with the SWAYSOCK of the Sway session. The driver reads the window positions from it, and xa11y the keyboard layout'),
    check('pipewire', await listens(path.join(process.env.XDG_RUNTIME_DIR ?? '', 'pipewire-0')),
      'Start PipeWire (systemctl --user start pipewire). The screenshot portal of Sway needs it'),
  ];
}

async function gnomeChecks(session: Bus): Promise<Check[]> {
  const overview = await overviewOpen(session).catch(() => undefined);
  return [
    check('screenshotPermission', await screenshotsGranted(session).catch(() => false), `Let apps take screenshots, or GNOME asks at the first capture: ${GRANT_SCREENSHOTS}`),
    ...(overview === undefined ? [] : [check('overviewClosed', !overview, 'Close the Activities overview (press Escape). While it is open, keys go to its search field')]),
  ];
}

async function waylandChecks(session: Bus | undefined): Promise<Check[]> {
  const display = process.env.WAYLAND_DISPLAY ?? '';
  const gnome = session !== undefined
    && await session.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', [{ s: GNOME_SHELL }]).then((reply) => reply.i32() !== 0, () => false);
  const sway = Boolean(process.env.SWAYSOCK) || /sway/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
  return [
    check('waylandDisplay', existsSync(path.resolve(process.env.XDG_RUNTIME_DIR ?? '', display)), `${IN_SESSION}, with its WAYLAND_DISPLAY and XDG_RUNTIME_DIR`),
    check('uinput', await writable(UINPUT), existsSync(UINPUT)
      ? `Give the user of Appium write access to ${UINPUT} (the input group, or a udev rule), then restart Appium. Keys and the pointer go through it`
      : `Load the uinput kernel module (sudo modprobe uinput). Keys and the pointer go through ${UINPUT}`),
    ...(sway ? await swayChecks() : []),
    ...(gnome && session ? await gnomeChecks(session) : []),
  ];
}

/** What the Desktop session gives the Appium process: each fact that a session needs, and what to do when it is not true. */
export async function readiness(): Promise<Readiness> {
  const session = await Bus.connect(process.env.DBUS_SESSION_BUS_ADDRESS ?? '').catch(() => undefined);
  try {
    const checks = [
      check('sessionBus', session !== undefined, `${IN_SESSION}, with its DBUS_SESSION_BUS_ADDRESS`),
      check('accessibilityBus', session !== undefined && await works(accessibilityBus(session)), `${IN_SESSION}, with its AT-SPI bus. On GNOME, turn on org.gnome.desktop.interface toolkit-accessibility`),
      ...(WAYLAND_SESSION ? await waylandChecks(session) : [check('display', await works(serverAnswers()), `${IN_SESSION}, with its DISPLAY`)]),
    ];
    return { session: WAYLAND_SESSION ? 'wayland' : 'x11', checks, next: checks.find((c) => !c.ok)?.next };
  } finally {
    session?.close();
  }
}
