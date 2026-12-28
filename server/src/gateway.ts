// WebSocket 网关 — 连接身份注册 / C2S 消息路由 / 断线上报
// 任何消息都记为活跃 (失联/断线判定基准); 消息按 C2S type 路由到 matchmaking
// v0.99.0 (AI-05 信任边界硬化):
//   + sanitizeC2S 卫生层: 服务器对客户端数据零信任 — 逐字段校验/钳制/强制类型
//     (TS 类型在运行时被擦除, 此前 {name:{}} / moveX:"x" / moveX:1e15 可直接穿透崩溃或污染对局)
//   + 路由 switch 整体 try/catch (handler 异常不再打崩进程)
//   + 未知/畸形消息静默丢弃且不 touch (垃圾流量不能保活)
//   + 解析失败告警限频 (防 err.log 被刷爆)
import type { WebSocketServer } from 'ws';
import { Matchmaking } from './matchmaking';
import { AuthService } from './auth';
import type { C2S } from '../../src/net/protocol';

/** 数值钳制: 非有限数 → fallback; 否则夹取到 [lo, hi] */
function num(v: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof v === 'number' ? v : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}
const bool = (v: unknown): boolean => v === true;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** C2S 卫生层: 校验 + 归一化, 非法消息返回 null (静默丢弃)。
 *  输入轴夹取 [-1,1] (摇杆/键盘范围, 防 moveX=1e15 瞬移外挂);
 *  布尔严格 ===true (防 "false" 字符串 truthy 注入);
 *  未知 type / 非对象直接拒绝。 */
function sanitizeC2S(raw: unknown): C2S | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const m = raw as Record<string, unknown>;
  if (typeof m.type !== 'string') return null;
  switch (m.type) {
    case 'join':
      return { type: 'join', name: str(m.name, 32) };
    case 'create_room':
      return { type: 'create_room', mapId: str(m.mapId, 32), heroId: str(m.heroId, 32), mode: m.mode === '2v2' ? '2v2' : '1v1' };
    case 'join_room':
      return { type: 'join_room', roomId: str(m.roomId, 16), heroId: str(m.heroId, 32) };
    case 'leave_room':
      return { type: 'leave_room' };
    case 'queue':
      return { type: 'queue', heroId: str(m.heroId, 32), mapId: str(m.mapId, 32), mode: m.mode === '2v2' ? '2v2' : '1v1' };
    case 'cancel_queue':
      return { type: 'cancel_queue' };
    case 'input':
      return {
        type: 'input',
        moveX: num(m.moveX, 0, -1, 1),
        moveY: num(m.moveY, 0, -1, 1),
        skill1: bool(m.skill1),
        skill2: bool(m.skill2),
        skillUlt: bool(m.skillUlt),
        attack: bool(m.attack),
        switchTarget: bool(m.switchTarget),
      };
    case 'ping':
      return { type: 'ping', seq: Math.trunc(num(m.seq, 0, -1e9, 1e9)) };
    case 'pong':
      return { type: 'pong', seq: Math.trunc(num(m.seq, 0, -1e9, 1e9)) };
    // v1.0.0 账号系统: 凭证/账号字段截断 (token 128 / 账号 64 / 昵称 24 / 手机 32)
    case 'auth':
      return { type: 'auth', token: m.token ? str(m.token, 128) : null, guestId: m.guestId ? str(m.guestId, 64) : null };
    case 'register':
      return { type: 'register', account: str(m.account, 64), password: str(m.password, 64), nickname: m.nickname ? str(m.nickname, 24) : undefined };
    case 'login':
      return { type: 'login', account: str(m.account, 64), password: str(m.password, 64) };
    case 'bind':
      return { type: 'bind', phone: m.phone ? str(m.phone, 32) : undefined, account: m.account ? str(m.account, 64) : undefined, password: str(m.password, 64) };
    case 'update_nickname':
      return { type: 'update_nickname', name: str(m.name, 24) };
    default:
      return null;
  }
}

export function setupGateway(wss: WebSocketServer, mm: Matchmaking, auth: AuthService): void {
  let warnAt = 0; // 解析失败告警限频 (垃圾帧风暴不刷爆 err.log)
  wss.on('connection', (ws) => {
    // 新连接自动注册身份 (服务器分配数字 id; welcome 在 join 消息确认后下发)
    // v0.99.0: 注册失败 = 超连接上限/IP 频控 → 直接拒绝
    if (!mm.register(ws)) {
      try { ws.close(1013, '服务器繁忙, 请稍后再试'); } catch { /* ignore */ }
      return;
    }

    ws.on('message', (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(raw));
      } catch {
        const now = Date.now();
        if (now - warnAt > 5000) {
          warnAt = now;
          console.warn('[gateway] 忽略无法解析的消息', String(raw).slice(0, 120));
        }
        return;
      }
      const msg = sanitizeC2S(parsed);
      if (!msg) return; // 未知/畸形消息: 静默丢弃, 不 touch (垃圾流量不保活)
      // 任何消息都记为活跃 (失联/断线判定基准)
      mm.touch(ws);
      try {
        switch (msg.type) {
          case 'join':
            // 进入大厅 (改名)
            mm.handleJoin(ws, msg.name);
            break;
          case 'create_room':
            mm.createRoom(ws, msg.mapId, msg.heroId, msg.mode);
            break;
          case 'join_room':
            mm.joinRoom(ws, msg.roomId, msg.heroId);
            break;
          case 'leave_room':
            mm.leaveRoomByWs(ws);
            break;
          case 'queue':
            mm.enqueue(ws, msg.heroId, msg.mapId, msg.mode);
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
          case 'pong':
            // 客户端应答服务器 10s ping: 活跃度已由 touch 记录, 无需处理
            break;
          case 'auth':
            // v1.0.0 账号系统: 鉴权时序 auth → join (异步 scrypt, 异常已在 auth 层兜底)
            void auth.handleAuth(ws, msg, mm.sendToWs.bind(mm));
            break;
          case 'register':
            void auth.handleRegister(ws, msg, mm.sendToWs.bind(mm));
            break;
          case 'login':
            void auth.handleLogin(ws, msg, mm.sendToWs.bind(mm));
            break;
          case 'bind':
            void auth.handleBind(ws, msg, mm.sendToWs.bind(mm));
            break;
          case 'update_nickname':
            void auth.handleUpdateNickname(ws, msg, mm.sendToWs.bind(mm));
            break;
        }
      } catch (e) {
        // v0.99.0: handler 异常不再穿透 ws.on('message') 打崩进程 (此前一行畸形消息可崩溃全服)
        console.error('[gateway] 消息处理异常', msg.type, e);
      }
    });

    ws.on('close', () => {
      mm.disconnect(ws);
      auth.remove(ws);
    });
    ws.on('error', () => mm.disconnect(ws));
  });
}
