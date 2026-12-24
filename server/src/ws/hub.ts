import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { CommentaryUpdateEvent } from '../ai/commentary.js';
import type { InningsSummaryDTO } from '../ai/summaries.js';
import type { ChatMessageDTO } from '../chat/chatRepo.js';
import type { DbClient } from '../db.js';
import { getBallsAfterSeq, getMatchById } from '../match/ballsRepo.js';
import type { LeaderboardEntry } from '../match/predictions.js';
import type { BallDTO } from '../match/types.js';

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
export const DEFAULT_MAX_BUFFERED_BYTES = 1_048_576; // 1 MB

interface ClientState {
  ws: WebSocket;
  matchId: string;
  mode: 'buffering' | 'live';
  buffer: BallDTO[];
  lastSentSeq: number;
  isAlive: boolean;
}

export interface MatchWsHubOptions {
  db: DbClient;
  heartbeatIntervalMs?: number;
  maxBufferedBytes?: number;
  /** Optional hook invoked after subscribing (buffering) and before DB replay (used for race tests). */
  beforeReplay?: (matchId: string, since: number) => Promise<void>;
}

function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || raw === '') return 0;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export class MatchWsHub {
  private readonly db: DbClient;
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<ClientState>>();
  private readonly maxBufferedBytes: number;
  private readonly beforeReplay?: (matchId: string, since: number) => Promise<void>;
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(options: MatchWsHubOptions) {
    this.db = options.db;
    this.maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
    this.beforeReplay = options.beforeReplay;
    this.wss = new WebSocketServer({ noServer: true });

    const intervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimer = setInterval(() => this.runHeartbeat(), intervalMs);
    this.heartbeatTimer.unref?.();
  }

  attach(server: http.Server): void {
    server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      const requestUrl = req.url ?? '';
      let parsed: URL;
      try {
        parsed = new URL(requestUrl, `http://${req.headers.host ?? 'localhost'}`);
      } catch {
        socket.destroy();
        return;
      }

      if (parsed.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        void this.handleConnection(ws, parsed);
      });
    });
  }

  getClientCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  broadcastBall(ball: BallDTO): void {
    const room = this.rooms.get(ball.matchId);
    if (!room || room.size === 0) return;

    const payload = JSON.stringify(ball);

    for (const client of Array.from(room)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }

      // Drop slow clients before memory builds up.
      if (client.ws.bufferedAmount > this.maxBufferedBytes) {
        this.removeClient(client);
        client.ws.terminate();
        continue;
      }

      if (client.mode === 'buffering') {
        client.buffer.push(ball);
        continue;
      }

      if (ball.seq > client.lastSentSeq) {
        client.lastSentSeq = ball.seq;
        client.ws.send(payload);
      }
    }
  }

  broadcastChat(message: ChatMessageDTO): void {
    this.broadcastEvent(message.matchId, message);
  }

  broadcastLeaderboard(matchId: string, leaderboard: LeaderboardEntry[]): void {
    this.broadcastEvent(matchId, {
      type: 'leaderboard',
      matchId,
      leaderboard,
    });
  }

  broadcastCommentary(event: CommentaryUpdateEvent): void {
    this.broadcastEvent(event.matchId, event);
  }

  broadcastSummary(summary: InningsSummaryDTO): void {
    this.broadcastEvent(summary.matchId, summary);
  }

  private broadcastEvent(matchId: string, event: unknown): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const payload = JSON.stringify(event);

    for (const client of Array.from(room)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.ws.bufferedAmount > this.maxBufferedBytes) {
        this.removeClient(client);
        client.ws.terminate();
        continue;
      }
      client.ws.send(payload);
    }
  }

  close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const room of this.rooms.values()) {
      for (const client of room) {
        client.ws.close(1001, 'Server shutting down');
      }
      room.clear();
    }
    this.rooms.clear();

    return new Promise((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private runHeartbeat(): void {
    for (const room of this.rooms.values()) {
      for (const client of Array.from(room)) {
        if (!client.isAlive) {
          this.removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }
  }

  private addClient(client: ClientState): void {
    let room = this.rooms.get(client.matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(client.matchId, room);
    }
    room.add(client);
  }

  private removeClient(client: ClientState): void {
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(client.matchId);
    }
  }

  private async handleConnection(ws: WebSocket, url: URL): Promise<void> {
    const matchId = (url.searchParams.get('matchId') ?? '').trim();
    const since = parseNonNegativeInt(url.searchParams.get('since'));

    if (!matchId) {
      ws.close(1008, 'matchId query parameter is required');
      return;
    }

    if (since === null) {
      ws.close(1008, 'since must be a non-negative integer');
      return;
    }

    const match = await getMatchById(this.db, matchId).catch(() => null);
    if (!match) {
      ws.close(1008, 'Match not found');
      return;
    }

    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }

    // 1. Subscribe immediately and buffer live balls BEFORE reading history.
    const client: ClientState = {
      ws,
      matchId,
      mode: 'buffering',
      buffer: [],
      lastSentSeq: since,
      isAlive: true,
    };
    this.addClient(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', () => {
      this.removeClient(client);
    });

    ws.on('error', () => {
      this.removeClient(client);
    });

    try {
      if (this.beforeReplay) {
        await this.beforeReplay(matchId, since);
      }

      // 2. Replay stored balls strictly after `since`.
      const historical = await getBallsAfterSeq(this.db, matchId, since);
      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      for (const ball of historical) {
        if (ball.seq > client.lastSentSeq) {
          client.lastSentSeq = ball.seq;
          ws.send(JSON.stringify(ball));
        }
      }

      // 3. Synchronously flush buffered live balls, deduping by seq, then go live.
      client.buffer.sort((a, b) => a.seq - b.seq);
      for (const ball of client.buffer) {
        if (ball.seq > client.lastSentSeq) {
          client.lastSentSeq = ball.seq;
          ws.send(JSON.stringify(ball));
        }
      }
      client.buffer = [];
      client.mode = 'live';
    } catch (err) {
      console.error('WebSocket replay failed:', err);
      this.removeClient(client);
      ws.close(1011, 'Replay failed');
    }
  }
}
