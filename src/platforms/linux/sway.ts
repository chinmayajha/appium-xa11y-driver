import net from 'node:net';
import type { Rect } from '@crowecawcaw/xa11y';
import type { Frame } from '../platform';

const MAGIC = Buffer.from('i3-ipc');
const HEADER_BYTES = MAGIC.length + 8;
const GET_TREE = 4;
const REPLY_TIMEOUT_MS = 2000;

interface SwayNode {
  pid?: number;
  name?: string | null;
  shell?: string | null;
  visible?: boolean | null;
  rect: Rect;
  window_rect: Rect;
  deco_rect: Rect;
  nodes?: SwayNode[];
  floating_nodes?: SwayNode[];
}

/** The window tree of the Sway that owns the socket. */
export function swayTree(socketPath: string): Promise<SwayNode> {
  return new Promise<SwayNode>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let data = Buffer.alloc(0);
    const fail = (e: Error) => {
      socket.destroy();
      reject(e);
    };
    socket.setTimeout(REPLY_TIMEOUT_MS, () => fail(new Error(`Sway did not give its window tree in ${REPLY_TIMEOUT_MS / 1000} s`)));
    socket.once('error', fail);
    socket.once('close', () => reject(new Error('Sway closed the connection before it gave its window tree')));
    socket.once('connect', () => {
      const request = Buffer.alloc(HEADER_BYTES);
      MAGIC.copy(request);
      request.writeUInt32LE(GET_TREE, MAGIC.length + 4);
      socket.write(request);
    });
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      const end = data.length >= HEADER_BYTES ? HEADER_BYTES + data.readUInt32LE(MAGIC.length) : Infinity;
      if (data.length < end) {
        return;
      }
      try {
        resolve(JSON.parse(data.toString('utf8', HEADER_BYTES, end)));
        socket.destroy();
      } catch (e) {
        fail(e as Error);
      }
    });
  });
}

function* waylandWindows(node: SwayNode): Generator<SwayNode> {
  if (node.pid !== undefined && node.shell === 'xdg_shell') {
    yield node;
  }
  for (const child of [...node.nodes ?? [], ...node.floating_nodes ?? []]) {
    yield* waylandWindows(child);
  }
}

export interface SwayWindow {
  /** Where Sway shows the frame of the window: its surface without the shadow that the app draws. */
  frame: Rect;
  /** The borders and the title bar that Sway draws around the frame; a move and a resize include them. */
  borders: Frame;
}

/** The app's Wayland window titled `title`, where Sway shows it; undefined unless the app has exactly one window, or exactly one with this title. */
export async function swayWindow(pid: number, title: string): Promise<SwayWindow | undefined> {
  const socketPath = process.env.SWAYSOCK;
  if (!socketPath) {
    return undefined;
  }
  // A window that Sway hides (a tab behind another, another workspace) counts too: it must not take the place of the one window in view.
  const own = [...waylandWindows(await swayTree(socketPath))].filter((n) => n.pid === pid);
  const [match, ...others] = own.length > 1 ? own.filter((n) => (n.name ?? '') === title) : own;
  if (!match?.visible || others.length) {
    return undefined;
  }
  const { rect, window_rect: inside, deco_rect: titleBar } = match;
  return {
    frame: { x: rect.x + inside.x, y: rect.y + inside.y, width: inside.width, height: inside.height },
    borders: { left: inside.x, right: rect.width - inside.x - inside.width, top: titleBar.height + inside.y, bottom: rect.height - inside.y - inside.height },
  };
}
