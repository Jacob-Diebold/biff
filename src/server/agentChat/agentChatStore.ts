import type { Database } from "bun:sqlite";
import type { ChatMessage } from "../../shared/agentChat";

export interface ChatRow {
  id: number;
  claude_session_id: string | null;
  model: string;
  permission_mode: string | null;
}

/** The chat stored under `scope`, such as `pr:owner/name/12`. */
export function queryChat(db: Database, scope: string): ChatRow | undefined {
  return (
    db
      .query<ChatRow, [string]>(
        "SELECT id,claude_session_id,model,permission_mode FROM agent_chats WHERE scope=?",
      )
      .get(scope) ?? undefined
  );
}

/** A chat's messages, oldest first. */
export function queryChatMessages(db: Database, chat: number): ChatMessage[] {
  return db
    .query<
      {
        id: number;
        role: ChatMessage["role"];
        body: string;
        detail: string | null;
        created_at_ms: number;
      },
      [number]
    >(
      "SELECT id,role,body,detail,created_at_ms FROM agent_chat_messages WHERE agent_chat_id=? ORDER BY id",
    )
    .all(chat)
    .map((row) => ({
      id: row.id,
      role: row.role,
      body: row.body,
      ...(row.detail ? { detail: row.detail } : {}),
      createdAtMs: row.created_at_ms,
    }));
}

/** Create the chat for `scope`, or switch an existing one to `model`. */
export function upsertChat(db: Database, scope: string, model: string, nowMs: number): ChatRow {
  db.query(
    `INSERT INTO agent_chats (scope,model,updated_at_ms) VALUES (?,?,?)
      ON CONFLICT(scope) DO UPDATE SET model=excluded.model, updated_at_ms=excluded.updated_at_ms`,
  ).run(scope, model, nowMs);
  return queryChat(db, scope)!;
}

/** Append one message to a chat. */
export function insertChatMessage(
  db: Database,
  chat: number,
  role: ChatMessage["role"],
  body: string,
  detail: string | undefined,
  nowMs: number,
): void {
  db.query(
    "INSERT INTO agent_chat_messages (agent_chat_id,role,body,detail,created_at_ms) VALUES (?,?,?,?,?)",
  ).run(chat, role, body, detail ?? null, nowMs);
}

/** Record the Claude Code session a turn ran in; `permissionMode` is kept when undefined. */
export function updateChatSession(
  db: Database,
  chat: number,
  claudeSession: string | undefined,
  permissionMode: string | undefined,
  nowMs: number,
): void {
  db.query(
    `UPDATE agent_chats SET claude_session_id=COALESCE(?,claude_session_id),
      permission_mode=COALESCE(?,permission_mode), updated_at_ms=? WHERE id=?`,
  ).run(claudeSession ?? null, permissionMode ?? null, nowMs, chat);
}

/**
 * Empty a chat so its next message starts a new Claude Code session.
 *
 * Deletes the chat's messages and clears its session ID and permission mode.
 */
export function storeChatReset(db: Database, chat: number, nowMs: number): void {
  db.transaction(() => {
    db.query("DELETE FROM agent_chat_messages WHERE agent_chat_id=?").run(chat);
    db.query(
      "UPDATE agent_chats SET claude_session_id=NULL, permission_mode=NULL, updated_at_ms=? WHERE id=?",
    ).run(nowMs, chat);
  })();
}
