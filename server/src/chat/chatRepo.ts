import type { DbClient } from '../db.js';

export interface ChatMessageDTO {
  type: 'chat';
  seq: number;
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

interface ChatDbRow {
  id: string;
  seq: number | string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: string | Date;
}

function toChatDto(row: ChatDbRow): ChatMessageDTO {
  return {
    type: 'chat',
    seq: Number(row.seq),
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    text: row.text,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export async function insertChatMessage(
  db: DbClient,
  input: { matchId: string; userId: string; userName: string; text: string },
): Promise<ChatMessageDTO> {
  const res = await db.query<ChatDbRow>(
    `INSERT INTO chat_messages (match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4)
     RETURNING id, seq, match_id, user_id, user_name, text, created_at`,
    [input.matchId, input.userId, input.userName, input.text],
  );
  return toChatDto(res.rows[0]);
}

export async function getChatMessages(
  db: DbClient,
  matchId: string,
  sinceSeq = 0,
  limit = 50,
): Promise<ChatMessageDTO[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));

  if (sinceSeq > 0) {
    const res = await db.query<ChatDbRow>(
      `SELECT id, seq, match_id, user_id, user_name, text, created_at
       FROM chat_messages
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT $3`,
      [matchId, sinceSeq, safeLimit],
    );
    return res.rows.map(toChatDto);
  }

  // Initial load: fetch most recent N messages, return in ascending seq order.
  const res = await db.query<ChatDbRow>(
    `SELECT id, seq, match_id, user_id, user_name, text, created_at
     FROM (
       SELECT id, seq, match_id, user_id, user_name, text, created_at
       FROM chat_messages
       WHERE match_id = $1
       ORDER BY seq DESC
       LIMIT $2
     ) recent
     ORDER BY seq ASC`,
    [matchId, safeLimit],
  );
  return res.rows.map(toChatDto);
}
