import type { Server as HttpServer, IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

/** События выполнения идут только в «комнату» своего workspace. */
export class Realtime {
  private rooms = new Map<string, Set<WebSocket>>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  attach(server: HttpServer, auth: (req: IncomingMessage) => string | null) {
    server.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/ws')) { socket.destroy(); return; }
      const origin = req.headers.origin;
      if (origin) {
        try { if (new URL(origin).host !== req.headers.host) { socket.destroy(); return; } } catch { socket.destroy(); return; }
      }
      const ws = auth(req);
      if (!ws) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
      this.wss.handleUpgrade(req, socket, head, client => {
        let room = this.rooms.get(ws);
        if (!room) this.rooms.set(ws, (room = new Set()));
        room.add(client);
        client.on('close', () => { room!.delete(client); if (!room!.size) this.rooms.delete(ws); });
        client.on('error', () => client.close());
        client.send(JSON.stringify({ type: 'hello' }));
      });
    });
  }

  send(workspaceId: string, msg: unknown) {
    const room = this.rooms.get(workspaceId);
    if (!room) return;
    const s = JSON.stringify(msg);
    for (const c of room) if (c.readyState === WebSocket.OPEN) c.send(s);
  }

  connections(workspaceId: string) { return this.rooms.get(workspaceId)?.size ?? 0; }
  close() { for (const room of this.rooms.values()) for (const c of room) c.terminate(); this.wss.close(); }
}
