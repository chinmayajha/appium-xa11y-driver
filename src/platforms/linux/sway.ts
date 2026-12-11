import net from 'node:net';
import type { Rect } from '@crowecawcaw/xa11y';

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
