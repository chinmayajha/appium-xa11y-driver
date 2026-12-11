import type { Element, Rect } from '@crowecawcaw/xa11y';
import { Bus, type Reader } from './dbus';
import { shared } from './replies';

const COORD_WINDOW = 1;
const NO_POSITION = -2147483648;

// GTK gives INT_MIN positions for an element that is not shown, and -1 sizes for one with no place in the window (a tab page).
export const placed = (r: Rect) => r.x !== NO_POSITION && r.y !== NO_POSITION && r.width >= 0 && r.height >= 0;

const ROOT_PATH = '/org/a11y/atspi/accessible/root';

const gtk4Apps = new Map<string, Promise<boolean | undefined>>();

/** The address of the AT-SPI bus: the environment gives it, or the session bus does. */
export async function atspiAddress(session?: Bus): Promise<string> {
  if (process.env.AT_SPI_BUS_ADDRESS) {
    return process.env.AT_SPI_BUS_ADDRESS;
  }
  const asked = session ?? await Bus.connect(process.env.DBUS_SESSION_BUS_ADDRESS ?? '');
  try {
    return (await asked.call('org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus', 'GetAddress')).str();
  } finally {
    if (!session) {
      asked.close();
    }
  }
}

const atspi = shared(() => atspiAddress().then(Bus.connect));

function variantString(r: Reader): string {
  r.sig();
  return r.str();
}

async function property(dest: string, iface: string, name: string): Promise<string> {
  const reply = await (await atspi()).call(dest, ROOT_PATH, 'org.freedesktop.DBus.Properties', 'Get', [{ s: iface }, { s: name }]);
  return variantString(reply);
}

/** Whether the element's app uses GTK 4, which reports no screen positions on X11; undefined when the app does not answer. */
export function isGtk4(busName: string): Promise<boolean | undefined> {
  let known = gtk4Apps.get(busName);
  if (!known) {
    known = Promise.all([
      property(busName, 'org.a11y.atspi.Application', 'ToolkitName'),
      property(busName, 'org.a11y.atspi.Application', 'Version'),
    ]).then(([name, version]) => name === 'GTK' && version.startsWith('4.'), () => {
      gtk4Apps.delete(busName);
      return undefined;
    });
    gtk4Apps.set(busName, known);
  }
  return known;
}

/** Extents relative to the element's top-level window. */
export async function windowExtents(el: Element): Promise<Rect> {
  const reply = await (await atspi()).call(
    String(el.raw.bus_name), String(el.raw.object_path), 'org.a11y.atspi.Component', 'GetExtents', [{ u: COORD_WINDOW }],
  );
  reply.struct();
  return { x: reply.i32(), y: reply.i32(), width: reply.i32(), height: reply.i32() };
}
