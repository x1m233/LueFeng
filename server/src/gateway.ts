// WebSocket 网关 — 连接身份注册 / C2S 消息路由 / 断线上报
// 任何消息都记为活跃 (失联/断线判定基准); 消息按 C2S type 路由到 matchmaking
import type { WebSocketServer } from 'ws';
import { Matchmaking } from './matchmaking';
import type { C2S } from '../../src/net/protocol';

export function setupGateway(wss: WebSocketServer, mm: Matchmaking): void {
  wss.on('connection', (ws) => {
    // 新连接自动注册身份 (服务器分配数字 id; welcome 在 join 消息确认后下发)
    mm.register(ws);

    ws.on('message', (raw) => {
      let msg: C2S;
      try {
        msg = JSON.parse(String(raw)) as C2S;
      } catch {
        console.warn('[gateway] 忽略无法解析的消息', String(raw).slice(0, 120));
        return;
      }
      // 任何消息都记为活跃 (失联/断线判定基准)
      mm.touch(ws);
      switch (msg.type) {
        case 'join':
          // 进入大厅 (改名)
          mm.handleJoin(ws, msg.name, msg.playerId ?? null, msg.roomId ?? null);
          break;
        case 'create_room':
          mm.createRoom(ws, msg.mapId, msg.heroId, msg.mode ?? '1v1');
          break;
        case 'join_room':
          mm.joinRoom(ws, msg.roomId, msg.heroId);
          break;
        case 'leave_room':
          mm.leaveRoomByWs(ws);
          break;
        case 'queue':
          mm.enqueue(ws, msg.heroId, msg.mapId, msg.mode ?? '1v1');
          break;
        case 'cancel_queue':
          mm.cancelQueue(ws);
          break;
        case 'input':
          mm.forwardInput(ws, msg);
          break;
        case 'ping':
          // 客户端 ping → pong (保活由 touch 更新)
          mm.handlePing(ws, msg.seq);
          break;
      }
    });

    ws.on('close', () => mm.disconnect(ws));
    ws.on('error', () => mm.disconnect(ws));
  });
}
