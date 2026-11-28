// The member roster: Discord account -> real name and tidbits. Tables in migrations/0102_bot_members.sql.
//
// Ground rules (also shown to members by /me):
// - Tidbits come from an admin (/roster or the admin's Google Sheet), the member themselves (/me), or are learned
//   from chat. Every tidbit records which.
// - Members change or remove their own name, armies and tidbits one at a time with /me. What a member sets or
//   clears themselves, admins and the sheet can't change.
// - When a member asks to be wiped, an admin runs /roster forget (forget()). It wipes the entry, even what the member
//   set themselves, and blocks admins, the sheet, server syncs and learning from adding anything again until the member
//   adds something themselves. Their name and armies then stay theirs to set, as if they had cleared them.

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
  /** Comma-separated, e.g. "Orks, Necrons". */
  armies: string | null;
  forgotten: boolean;
  tidbits: Tidbit[];
}

/** What announcements may use about a member. Forgotten members never appear. */
export interface MemberSummary {
  discordId: string;
  humanName: string | null;
  displayName: string | null;
  armies: string | null;
  tidbits: { text: string; source: TidbitSource }[];
}

/** A Discord account as an interaction or the member list shows it. */
export interface Who {
  id: string;
  username: string;
  globalName?: string | null;
  nick?: string | null;
}

export type WriteResult = { ok: true; id: number } | { ok: false; reason: "forgotten" | "full" | "duplicate" | "self-set" | "opted-out" };

/**
 * There's no real cap on tidbits: tidbitsPerMember is only a safety stop against a runaway script or spam. It applies
 * per source, so the admin's sheet can't fill up the room a member has for their own.
 */
export const LIMITS = { realName: 80, tidbit: 300, tidbitsPerMember: 1000, armies: 200 } as const;

/**
 * Tidies a typed list of armies: split on commas, semicolons or new lines, trimmed, repeats dropped (ignoring case).
 * Armies that don't fit in LIMITS.armies are left off whole rather than cut in half. Null when nothing is left.
 */
export function normalizeArmies(text: string): string | null {
  const seen = new Set<string>();
  let out = "";
  for (const raw of text.split(/[,;\n\r]+/)) {
    const army = raw.trim().replace(/\s+/g, " ");
    if (!army || seen.has(army.toLowerCase())) continue;
    const next = out ? `${out}, ${army}` : army;
    if (next.length > LIMITS.armies) continue;
    seen.add(army.toLowerCase());
    out = next;
  }
  return out || null;
}

/** A tidbit picked up from chat lately, with whom it is about, for a cameo in an announcement. */
export interface RecentCallback {
  discordId: string;
  humanName: string | null;
  displayName: string | null;
  armies: string | null;
  text: string;
}

export interface MemberStore {
  /** For announcements: the members among these Discord ids that the bot knows, skipping anyone marked forgotten. */
  getMembers(discordUserIds: string[]): Promise<MemberSummary[]>;
  get(userId: string): Promise<MemberProfile | null>;
  /** Up to `limit` tidbits learned from chat since then, in random order, skipping forgotten members. */
  recentCallbacks(sinceIso: string, limit: number): Promise<RecentCallback[]>;
  /** Everyone on the roster except members marked forgotten. */
  list(): Promise<MemberProfile[]>;
  /** Refreshes username and display name when someone uses the bot. Never creates a row. */
  seen(who: Who, now: string): Promise<void>;
  /**
   * Adds or refreshes everyone in the server's member list. A real name found in brackets in the display name
   * fills an empty real name but never replaces one. Forgotten members are left alone.
   */
  syncServer(members: Who[], now: string): Promise<{ total: number }>;
  /**
   * `by` is "self" when the member sets it. Writes by anyone else are refused for forgotten members. Null clears the
   * name; cleared by the member ("self"), it then can't be set by admins, the sheet or server syncs.
   */
  setRealName(who: Who, name: string | null, by: "admin" | "self", now: string): Promise<WriteResult>;
  /**
   * Sets the armies a member plays (already through normalizeArmies), or clears them with null. Same rules as
   * setRealName: an admin can't change armies the member set or cleared themselves, and the sheet can't change
   * armies an admin or the member set or cleared.
   */
  setArmies(who: Who, armies: string | null, by: "admin" | "self", now: string): Promise<WriteResult>;
  addTidbit(
    who: Who, text: string, source: TidbitSource, addedBy: string | null, now: string, sourceRef?: string | null,
  ): Promise<WriteResult>;
  /** Removes one of this member's tidbits by its id (shown as #id by /me show and /roster show). */
  removeTidbit(userId: string, tidbitId: number, now: string): Promise<boolean>;
  forget(userId: string, now: string): Promise<void>;
}

/**
 * Fingerprint of a tidbit's text (SHA-256 of it trimmed and lowercased), kept after a removal so the admin's sheet
 * can't re-add it, without keeping the words themselves.
 */
export async function tidbitKey(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text.trim().toLowerCase()));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function displayOf(who: Who): string {
  return who.nick || who.globalName || who.username;
}

/** Bracketed text that is a tag, not a name: "(he/him)", "(AFK)", "(she)". */
/** Lowercase, without apostrophes or dots: entries are matched the way looksLikeName normalises each word. */
const NOT_A_NAME = new Set([
  "he", "him", "his", "she", "her", "hers", "they", "them", "their", "any", "afk", "away", "brb", "new", "mod", "admin", "bot", "lfg",
  // 40k armies and their shorthand, which people also put in brackets
  "ork", "orks", "necron", "necrons", "tau", "tyranid", "tyranids", "nids", "eldar", "aeldari", "craftworlds", "drukhari",
  "harlequins", "ynnari", "custodes", "sisters", "sororitas", "adepta", "guard", "astra", "militarum", "imperial", "knights",
  "votann", "squats", "admech", "mechanicus", "adeptus", "marines", "marine", "space", "chaos", "csm", "dg", "gsc", "sm",
  "ultramarines", "blood", "angels", "dark", "death", "grey", "world", "eaters", "thousand", "sons", "emperors", "children",
  "night", "lords", "word", "bearers", "alpha", "legion", "iron", "warriors", "white", "scars", "raven", "salamanders",
  "wolves", "templars", "deathwatch", "genestealer", "cult", "cults", "daemons", "khorne", "nurgle", "tzeentch", "slaanesh",
  "leagues", "agents", "inquisition", "titans",
]);

/**
 * Seattle GrimDark puts real names in brackets: "Standish (Alex): Fascist 2" -> "Alex".
 * Returns null when there are no brackets, or they hold something that doesn't look like a name
 * (pronouns, tags, numbers, emoji, or more than three words).
 */
export function realNameFrom(displayName: string): string | null {
  for (const m of displayName.matchAll(/\(([^()]+)\)/g)) {
    const name = m[1]!.trim().replace(/\s+/g, " ");
    if (looksLikeName(name)) return name;
  }
  return null;
}

function looksLikeName(name: string): boolean {
  if (!name || name.length > LIMITS.realName) return false;
  if (!/^\p{L}[\p{L}\p{M}'’. -]*$/u.test(name)) return false;
  const words = name.split(" ");
  return words.length <= 3 && !words.some((w) => NOT_A_NAME.has(w.toLowerCase().replace(/[.'’]/g, "")));
}

interface MemberRow {
  id: number;
  user_id: string;
  username: string | null;
  display_name: string | null;
  real_name: string | null;
  armies: string | null;
  forgotten: number;
}

const COLUMNS = "id, user_id, username, display_name, real_name, armies, forgotten";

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
      id: r.id, userId: r.user_id, username: r.username, displayName: r.display_name, realName: r.real_name, armies: r.armies,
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
        discordId: r.user_id, humanName: r.real_name, displayName: r.display_name, armies: r.armies,
        tidbits: (tidbits.get(r.id) ?? []).map((t) => ({ text: t.text, source: t.source })),
      }));
    },

    async recentCallbacks(sinceIso, limit) {
      const { results } = await db
        .prepare(
          `SELECT m.user_id AS discordId, m.real_name AS humanName, m.display_name AS displayName, m.armies, t.text
           FROM bot_member_tidbits t JOIN bot_members m ON m.id = t.member_id
           WHERE t.source = 'learned' AND t.created_at >= ?1 AND m.forgotten = 0
           ORDER BY random() LIMIT ?2`,
        )
        .bind(sinceIso, limit)
        .all<RecentCallback>();
      return results;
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
      // The list goes in as JSON values, in chunks so no single value gets too big for D1.
      const upsert = db
        .prepare(
          `INSERT INTO bot_members (user_id, username, display_name, real_name, real_name_source, created_at, updated_at)
           SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.username'), json_extract(j.value, '$.display'),
                  json_extract(j.value, '$.name'), CASE WHEN json_extract(j.value, '$.name') IS NULL THEN NULL ELSE 'discord' END, ?2, ?2
           FROM json_each(?1) j WHERE true
           ON CONFLICT (user_id) DO UPDATE SET
             username = excluded.username,
             display_name = excluded.display_name,
             -- A name is filled from brackets only when none is set, never for a member who controls their own, and
             -- never after it was cleared in the admin's sheet (source 'sheet' with no name).
             real_name_source = CASE WHEN bot_members.real_name IS NULL AND excluded.real_name IS NOT NULL
                                      AND COALESCE(bot_members.real_name_source, '') NOT IN ('self', 'sheet') THEN 'discord' ELSE bot_members.real_name_source END,
             real_name = CASE WHEN bot_members.real_name_source IN ('self', 'sheet') THEN bot_members.real_name
                              ELSE COALESCE(bot_members.real_name, excluded.real_name) END,
             updated_at = excluded.updated_at
           WHERE bot_members.forgotten = 0
             AND (bot_members.username IS NOT excluded.username OR bot_members.display_name IS NOT excluded.display_name
                  OR (bot_members.real_name IS NULL AND excluded.real_name IS NOT NULL
                      AND COALESCE(bot_members.real_name_source, '') NOT IN ('self', 'sheet')))`,
        );
      const CHUNK = 1000;
      const chunks = Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, n) => rows.slice(n * CHUNK, (n + 1) * CHUNK));
      if (chunks.length) await db.batch(chunks.map((c) => upsert.bind(JSON.stringify(c), now)));
      return { total: rows.length };
    },

    async setRealName(who, name, by, now) {
      const m = await ensure(who, now);
      if (m.forgotten && by !== "self") return { ok: false, reason: "forgotten" };
      if (by !== "self") {
        const cur = await db.prepare("SELECT real_name AS n, real_name_source AS s FROM bot_members WHERE id = ?1").bind(m.id).first<{ n: string | null; s: string | null }>();
        // 'self' with no name means they cleared it themselves (or were forgotten).
        if (cur?.s === "self") return { ok: false, reason: cur.n ? "self-set" : "opted-out" };
      }
      // Clearing it isn't adding anything, so it leaves a forgotten member forgotten.
      if (name) await unforget(m, who, now);
      // The checks are repeated in the write, in case forget() or the member's own /me lands in between.
      const res = await db
        .prepare(
          `UPDATE bot_members SET real_name = ?2, real_name_source = ?3, updated_at = ?4
           WHERE id = ?1 AND (?3 = 'self' OR (forgotten = 0 AND real_name_source IS NOT 'self'))`,
        )
        .bind(m.id, name, by, now)
        .run();
      if (!res.meta.changes) {
        const cur = await db.prepare("SELECT forgotten AS f, real_name AS n, real_name_source AS s FROM bot_members WHERE id = ?1").bind(m.id).first<{ f: number; n: string | null; s: string | null }>();
        if (cur?.f || cur?.s !== "self") return { ok: false, reason: "forgotten" };
        return { ok: false, reason: cur.n ? "self-set" : "opted-out" };
      }
      return { ok: true, id: m.id };
    },

    async setArmies(who, armies, by, now) {
      const m = await ensure(who, now);
      if (m.forgotten && by !== "self") return { ok: false, reason: "forgotten" };
      if (by !== "self") {
        const cur = await db.prepare("SELECT armies AS a, armies_source AS s FROM bot_members WHERE id = ?1").bind(m.id).first<{ a: string | null; s: string | null }>();
        if (cur?.s === "self") return { ok: false, reason: cur.a ? "self-set" : "opted-out" };
      }
      // Clearing them isn't adding anything, so it leaves a forgotten member forgotten.
      if (armies) await unforget(m, who, now);
      // Whoever clears them keeps them: a member's 'self' locks out admins and the sheet, an admin's locks out the sheet.
      const source = by;
      const res = await db
        .prepare(
          `UPDATE bot_members SET armies = ?2, armies_source = ?3, updated_at = ?4
           WHERE id = ?1 AND (?5 = 'self' OR (forgotten = 0 AND armies_source IS NOT 'self'))`,
        )
        .bind(m.id, armies, source, now, by)
        .run();
      if (!res.meta.changes) {
        // Something changed since the check above: say what.
        const cur = await db.prepare("SELECT forgotten AS f, armies AS a, armies_source AS s FROM bot_members WHERE id = ?1").bind(m.id).first<{ f: number; a: string | null; s: string | null }>();
        if (cur?.f || cur?.s !== "self") return { ok: false, reason: "forgotten" };
        return { ok: false, reason: cur.a ? "self-set" : "opted-out" };
      }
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
           WHERE (?3 = 'self' OR (SELECT forgotten FROM bot_members WHERE id = ?1) = 0)
             AND NOT EXISTS (SELECT 1 FROM bot_member_tidbits WHERE member_id = ?1 AND lower(text) = lower(?2))
             AND (SELECT COUNT(*) FROM bot_member_tidbits WHERE member_id = ?1 AND source = ?3 AND source_ref IS NOT 'sheet') < ?7
           RETURNING id`,
        )
        .bind(m.id, text, source, addedBy, sourceRef, now, LIMITS.tidbitsPerMember)
        .first<{ id: number }>();
      if (!row) {
        if (source !== "self" && (await db.prepare("SELECT forgotten FROM bot_members WHERE id = ?1").bind(m.id).first<{ forgotten: number }>())?.forgotten) {
          return { ok: false, reason: "forgotten" };
        }
        const dup = await db
          .prepare("SELECT 1 AS dup FROM bot_member_tidbits WHERE member_id = ?1 AND lower(text) = lower(?2)")
          .bind(m.id, text)
          .first<{ dup: number }>();
        return { ok: false, reason: dup ? "duplicate" : "full" };
      }
      await unforget(m, who, now);
      return { ok: true, id: row.id };
    },

    async removeTidbit(userId, tidbitId, now) {
      if (!Number.isInteger(tidbitId) || tidbitId < 1) return false;
      const t = await db
        .prepare(
          `SELECT t.id, t.member_id, t.text, t.source_ref FROM bot_member_tidbits t JOIN bot_members m ON m.id = t.member_id
           WHERE m.user_id = ?1 AND t.id = ?2`,
        )
        .bind(userId, tidbitId)
        .first<{ id: number; member_id: number; text: string; source_ref: string | null }>();
      if (!t) return false;
      const del = db.prepare("DELETE FROM bot_member_tidbits WHERE id = ?1").bind(t.id);
      // Remember the removal, whatever the source, so the admin's sheet can't bring the same text back.
      await db.batch([
        db.prepare("INSERT OR REPLACE INTO bot_member_tidbit_removals (member_id, text_key, removed_at) VALUES (?1, ?2, ?3)")
          .bind(t.member_id, await tidbitKey(t.text), now),
        del,
      ]);
      return true;
    },

    async forget(userId, now) {
      // First the opt-out, so nothing new (admin, sheet, sync, learning) can land while the rest is wiped.
      // real_name_source 'self' with no name: only the member can set a name again, never the sheet.
      await db
        .prepare(
          `INSERT INTO bot_members (user_id, forgotten, real_name_source, armies_source, created_at, updated_at) VALUES (?1, 1, 'self', 'self', ?2, ?2)
           ON CONFLICT (user_id) DO UPDATE SET username = NULL, display_name = NULL, real_name = NULL, real_name_source = 'self',
             armies = NULL, armies_source = 'self', forgotten = 1, updated_at = ?2,
             sheet_real_name = NULL, sheet_armies = NULL, sheet_synced_at = NULL`,
        )
        .bind(userId, now)
        .run();
      // Their replies to the bot's answers too (feedback.ts doesn't save new ones from a forgotten member),
      // and the notes the bot made from those replies: rejected notes are never used in answers.
      await db.batch([
        db.prepare("DELETE FROM bot_replies WHERE author_id = ?1").bind(userId),
        db.prepare(
          `UPDATE bot_corrections SET status = 'rejected', reviewed_by = 'forgotten', reviewed_at = ?2
           WHERE author_id = ?1 AND source = 'reply' AND status != 'rejected'`,
        ).bind(userId, now),
        // Shorthand they taught the bot that nobody has reviewed yet goes. Reviewed terms stay (they are about the
        // game, not them, and a rejected one must stay rejected), but no longer say who added them.
        db.prepare("DELETE FROM bot_glossary_terms WHERE author_id = ?1 AND status = 'active'").bind(userId),
        db.prepare("UPDATE bot_glossary_terms SET author_id = 'forgotten', author_name = 'a member' WHERE author_id = ?1").bind(userId),
        db.prepare("UPDATE bot_glossary_terms SET reviewed_by = 'forgotten' WHERE reviewed_by = ?1").bind(userId),
      ]);
      const { results: wiped } = await db
        .prepare("SELECT t.id, t.member_id, t.text FROM bot_member_tidbits t JOIN bot_members m ON m.id = t.member_id WHERE m.user_id = ?1")
        .bind(userId)
        .all<{ id: number; member_id: number; text: string }>();
      if (!wiped.length) return;
      // If they come back with /me later, the admin's sheet must not refill what they wiped: keep fingerprints only.
      const keys = await Promise.all(wiped.map(async (t) => ({ m: t.member_id, k: await tidbitKey(t.text) })));
      await db.batch([
        db.prepare(
          `INSERT OR REPLACE INTO bot_member_tidbit_removals (member_id, text_key, removed_at)
           SELECT json_extract(value, '$.m'), json_extract(value, '$.k'), ?2 FROM json_each(?1)`,
        ).bind(JSON.stringify(keys), now),
        db.prepare("DELETE FROM bot_member_tidbits WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(wiped.map((t) => t.id))),
      ]);
    },
  };
}
