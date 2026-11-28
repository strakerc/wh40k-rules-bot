// The member roster: Discord account -> real name and tidbits. Tables in migrations/0102_bot_members.sql.
//
// Ground rules (also shown to members by /me):
// - Tidbits come from an admin (/roster or the admin's Google Sheet), the member themselves (/me), or are learned
//   from chat. Every tidbit records which.
// - /forget-me wipes the member's entry and blocks admins, the sheet, server syncs and learning from adding anything
//   again, until the member adds something themselves.

export type TidbitSource = "admin" | "self" | "learned";

export interface Tidbit {
  id: number;
  text: string;
  source: TidbitSource;
  created_at: string;
}

export interface MemberProfile {
  id: number;
  userId: string;
  username: string | null;
  displayName: string | null;
  realName: string | null;
  forgotten: boolean;
  tidbits: Tidbit[];
}

/** What announcements may use about a member. Forgotten members never appear. */
export interface MemberSummary {
  discordId: string;
  humanName: string | null;
  displayName: string | null;
  tidbits: { text: string; source: TidbitSource }[];
}

/** A Discord account as an interaction or the member list shows it. */
export interface Who {
  id: string;
  username: string;
  globalName?: string | null;
  nick?: string | null;
}

export type WriteResult = { ok: true; id: number } | { ok: false; reason: "forgotten" | "full" | "duplicate" };

export const LIMITS = { realName: 80, tidbit: 300, tidbitsPerMember: 30 } as const;

export interface MemberStore {
  /** For announcements: the members among these Discord ids that the bot knows, skipping anyone who used /forget-me. */
  getMembers(discordUserIds: string[]): Promise<MemberSummary[]>;
  get(userId: string): Promise<MemberProfile | null>;
  /** Everyone on the roster except members who used /forget-me. */
  list(): Promise<MemberProfile[]>;
  /** Refreshes username and display name when someone uses the bot. Never creates a row. */
  seen(who: Who, now: string): Promise<void>;
  /**
   * Adds or refreshes everyone in the server's member list. A real name found in brackets in the display name
   * fills an empty real name but never replaces one. Forgotten members are left alone.
   */
  syncServer(members: Who[], now: string): Promise<{ total: number }>;
  /** `by` is "self" when the member sets it. Writes by anyone else are refused for forgotten members. */
  setRealName(who: Who, name: string, by: "admin" | "self", now: string): Promise<WriteResult>;
  addTidbit(
    who: Who, text: string, source: TidbitSource, addedBy: string | null, now: string, sourceRef?: string | null,
  ): Promise<WriteResult>;
  /** Removes the n-th tidbit (1-based, oldest first) as listed by get(). */
  removeTidbit(userId: string, position: number): Promise<boolean>;
  forget(userId: string, now: string): Promise<void>;
}

export function displayOf(who: Who): string {
  return who.nick || who.globalName || who.username;
}

/** Bracketed text that is a tag, not a name: "(he/him)", "(AFK)", "(she)". */
const NOT_A_NAME = new Set(["he", "him", "his", "she", "her", "hers", "they", "them", "their", "any", "afk", "away", "brb", "new", "mod", "admin", "bot", "lfg"]);

/**
 * Seattle GrimDark puts real names in brackets: "Standish (Alex): Fascist 2" -> "Alex".
 * Returns null when there are no brackets, or they hold something that doesn't look like a name
 * (pronouns, tags, numbers, emoji, or more than three words).
 */
export function realNameFrom(displayName: string): string | null {
  const m = /\(([^()]+)\)/.exec(displayName);
  const name = m?.[1]?.trim().replace(/\s+/g, " ");
  if (!name || name.length > LIMITS.realName) return null;
  if (!/^\p{L}[\p{L}\p{M}'’. -]*$/u.test(name)) return null;
  const words = name.split(" ");
  if (words.length > 3 || words.some((w) => NOT_A_NAME.has(w.toLowerCase().replace(/[.'’]/g, "")))) return null;
  return name;
}

interface MemberRow {
  id: number;
  user_id: string;
  username: string | null;
  display_name: string | null;
  real_name: string | null;
  forgotten: number;
}

const COLUMNS = "id, user_id, username, display_name, real_name, forgotten";

export function d1MemberStore(db: D1Database): MemberStore {
  async function tidbitsOf(memberIds: number[]): Promise<Map<number, Tidbit[]>> {
    const out = new Map<number, Tidbit[]>();
    if (!memberIds.length) return out;
    // D1 caps bound parameters, so id lists go in as one JSON value.
    const { results } = await db
      .prepare("SELECT id, member_id, text, source, created_at FROM bot_member_tidbits WHERE member_id IN (SELECT value FROM json_each(?1)) ORDER BY id")
      .bind(JSON.stringify(memberIds))
      .all<Tidbit & { member_id: number }>();
    for (const { member_id, ...t } of results) {
      const list = out.get(member_id) ?? [];
      list.push(t);
      out.set(member_id, list);
    }
    return out;
  }

  function profile(r: MemberRow, tidbits: Tidbit[]): MemberProfile {
    return {
      id: r.id, userId: r.user_id, username: r.username, displayName: r.display_name, realName: r.real_name,
      forgotten: !!r.forgotten, tidbits,
    };
  }

  /** The member's row, created if missing. */
  async function ensure(who: Who, now: string): Promise<MemberRow> {
    const row = await db
      .prepare(
        `INSERT INTO bot_members (user_id, username, display_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT (user_id) DO UPDATE SET user_id = user_id
         RETURNING ${COLUMNS}`,
      )
      .bind(who.id, who.username, displayOf(who), now)
      .first<MemberRow>();
    if (!row) throw new Error("upsert into bot_members returned no row");
    return row;
  }

  async function unforget(m: MemberRow, who: Who, now: string): Promise<void> {
    if (!m.forgotten) return;
    await db
      .prepare("UPDATE bot_members SET forgotten = 0, username = ?2, display_name = ?3, updated_at = ?4 WHERE id = ?1")
      .bind(m.id, who.username, displayOf(who), now)
      .run();
  }

  return {
    async getMembers(discordUserIds) {
      const ids = [...new Set(discordUserIds)];
      if (!ids.length) return [];
      const { results } = await db
        .prepare(`SELECT ${COLUMNS} FROM bot_members WHERE forgotten = 0 AND user_id IN (SELECT value FROM json_each(?1))`)
        .bind(JSON.stringify(ids))
        .all<MemberRow>();
      const tidbits = await tidbitsOf(results.map((r) => r.id));
      return results.map((r) => ({
        discordId: r.user_id, humanName: r.real_name, displayName: r.display_name,
        tidbits: (tidbits.get(r.id) ?? []).map((t) => ({ text: t.text, source: t.source })),
      }));
    },

    async get(userId) {
      const r = await db.prepare(`SELECT ${COLUMNS} FROM bot_members WHERE user_id = ?1`).bind(userId).first<MemberRow>();
      if (!r) return null;
      return profile(r, (await tidbitsOf([r.id])).get(r.id) ?? []);
    },

    async list() {
      const { results } = await db
        .prepare(`SELECT ${COLUMNS} FROM bot_members WHERE forgotten = 0 ORDER BY lower(COALESCE(real_name, display_name, username))`)
        .all<MemberRow>();
      const tidbits = await tidbitsOf(results.map((r) => r.id));
      return results.map((r) => profile(r, tidbits.get(r.id) ?? []));
    },

    async seen(who, now) {
      // Only writes when something changed, so routine use costs one statement and no row churn.
      await db
        .prepare(
          `UPDATE bot_members SET username = ?2, display_name = ?3, updated_at = ?4
           WHERE user_id = ?1 AND forgotten = 0 AND (username IS NOT ?2 OR display_name IS NOT ?3)`,
        )
        .bind(who.id, who.username, displayOf(who), now)
        .run();
    },

    async syncServer(members, now) {
      const rows = members.map((m) => {
        const display = displayOf(m);
        return { id: m.id, username: m.username, display, name: realNameFrom(display) };
      });
      // One statement for the whole server, with the list as one JSON value.
      await db
        .prepare(
          `INSERT INTO bot_members (user_id, username, display_name, real_name, created_at, updated_at)
           SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.username'), json_extract(j.value, '$.display'),
                  json_extract(j.value, '$.name'), ?2, ?2
           FROM json_each(?1) j WHERE true
           ON CONFLICT (user_id) DO UPDATE SET
             username = excluded.username,
             display_name = excluded.display_name,
             real_name = COALESCE(bot_members.real_name, excluded.real_name),
             updated_at = excluded.updated_at
           WHERE bot_members.forgotten = 0
             AND (bot_members.username IS NOT excluded.username OR bot_members.display_name IS NOT excluded.display_name
                  OR (bot_members.real_name IS NULL AND excluded.real_name IS NOT NULL))`,
        )
        .bind(JSON.stringify(rows), now)
        .run();
      return { total: rows.length };
    },

    async setRealName(who, name, by, now) {
      const m = await ensure(who, now);
      if (m.forgotten && by !== "self") return { ok: false, reason: "forgotten" };
      await unforget(m, who, now);
      await db.prepare("UPDATE bot_members SET real_name = ?2, updated_at = ?3 WHERE id = ?1").bind(m.id, name, now).run();
      return { ok: true, id: m.id };
    },

    async addTidbit(who, text, source, addedBy, now, sourceRef = null) {
      const m = await ensure(who, now);
      if (m.forgotten && source !== "self") return { ok: false, reason: "forgotten" };
      // Check and insert in one statement, so two adds at once can't both slip past the limits.
      const row = await db
        .prepare(
          `INSERT INTO bot_member_tidbits (member_id, text, source, added_by, source_ref, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6
           WHERE NOT EXISTS (SELECT 1 FROM bot_member_tidbits WHERE member_id = ?1 AND lower(text) = lower(?2))
             AND (SELECT COUNT(*) FROM bot_member_tidbits WHERE member_id = ?1) < ?7
           RETURNING id`,
        )
        .bind(m.id, text, source, addedBy, sourceRef, now, LIMITS.tidbitsPerMember)
        .first<{ id: number }>();
      if (!row) {
        const dup = await db
          .prepare("SELECT 1 AS dup FROM bot_member_tidbits WHERE member_id = ?1 AND lower(text) = lower(?2)")
          .bind(m.id, text)
          .first<{ dup: number }>();
        return { ok: false, reason: dup ? "duplicate" : "full" };
      }
      await unforget(m, who, now);
      return { ok: true, id: row.id };
    },

    async removeTidbit(userId, position) {
      if (!Number.isInteger(position) || position < 1) return false;
      const res = await db
        .prepare(
          `DELETE FROM bot_member_tidbits WHERE id = (
             SELECT t.id FROM bot_member_tidbits t JOIN bot_members m ON m.id = t.member_id
             WHERE m.user_id = ?1 ORDER BY t.id LIMIT 1 OFFSET ?2)`,
        )
        .bind(userId, position - 1)
        .run();
      return (res.meta.changes ?? 0) > 0;
    },

    async forget(userId, now) {
      // Keep a bare row with the opt-out so a later server sync or the sheet can't bring them back.
      await db.batch([
        db.prepare("DELETE FROM bot_member_tidbits WHERE member_id IN (SELECT id FROM bot_members WHERE user_id = ?1)").bind(userId),
        db.prepare(
          `INSERT INTO bot_members (user_id, forgotten, created_at, updated_at) VALUES (?1, 1, ?2, ?2)
           ON CONFLICT (user_id) DO UPDATE SET username = NULL, display_name = NULL, real_name = NULL, forgotten = 1, updated_at = ?2`,
        ).bind(userId, now),
      ]);
    },
  };
}
