// WebSocket 网关 — 消息路由: 匹配 / 挑战 / 房间 / 输入转发 / 断线处理
import type { WebSocketServer } from 'ws';
import { Matchmaking } from './matchmaking';
import type { C2S } from '../../src/net/protocol';

export function setupGateway(wss: WebSocketServer, mm: Matchmaking): void {
  wss.on('connection', (ws) => {
    // 新连接自动注册为在线玩家 (服务器分配 id 与默认名)
    mm.register(ws);

    ws.on('message', (raw) => {
      let msg: C2S;
      try {
        msg = JSON.parse(String(raw)) as C2S;
      } catch {
        return;
      }
      switch (msg.type) {
        case 'set-name':
          mm.setName(ws, msg.name);
          break;
        case 'queue':
          mm.enqueue(ws, msg.hero);
          break;
        case 'cancel-queue':
          mm.dequeue(ws);
          break;
        case 'input':
          mm.forwardInput(ws, msg.seq, msg.input);
          break;
        case 'leave':
          mm.disconnect(ws);
          break;
        case 'challenge':
          mm.challenge(ws, msg.targetId, msg.hero);
          break;
        case 'accept-challenge':
          mm.acceptChallenge(ws, msg.fromId, msg.hero);
          break;
        case 'decline-challenge':
          mm.declineChallenge(ws, msg.fromId);
          break;
        case 'cancel-challenge':
          mm.cancelChallenge(ws, msg.targetId);
          break;
        case 'create-room':
          mm.createRoom(ws, msg.hero);
          break;
        case 'cancel-room':
          mm.cancelRoom(ws);
          break;
        case 'join-room':
          mm.joinRoom(ws, msg.roomId, msg.hero);
          break;
      }
    });
    ws.on('close', () => mm.disconnect(ws));
    ws.on('error', () => mm.disconnect(ws));
  });
}
