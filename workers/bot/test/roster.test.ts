import { describe, expect, it } from "vitest";
import { ADMINISTRATOR, listGuildMembers, MANAGE_GUILD, ResponseType, type Interaction } from "../src/discord";
import { handle } from "../src/handlers";
import { LIMITS, normalizeArmies, realNameFrom, type Who } from "../src/members";
import { parseCsv, SHEET_SYNC_SQL, SHEET_UNMATCHED_SQL, sheetRows, withKeys } from "../src/sheet";
import { syncCommands, syncMembers } from "../src/sync";
import { body, fakeDeps, interaction } from "./fakes";

const ADMIN_PERMS = String(MANAGE_GUILD);
const DAVE = { id: "100000000000000001", username: "grimdave", global_name: "Dave G" };
const ALEX: Who = { id: "100000000000000002", username: "standish", globalName: null, nick: "Standish (Alex): Fascist 2" };
const NOW = "2026-11-28T00:00:00.000Z";

/** The bot locked to the test server, as in production. */
const rosterDeps = (over: Parameters<typeof fakeDeps>[0] = {}) => fakeDeps({ allowedGuildId: "g1", ...over });

type Opt = { name: string; type: number; value?: string | number | boolean };

function command(name: string, sub: string | null, opts: Opt[] = [], over: Partial<Interaction> = {}): Interaction {
  const options = sub ? [{ name: sub, type: 1, options: opts }] : opts;
  return interaction({ data: { name, options }, ...over });
}

function asAdmin(i: Interaction, perms = ADMIN_PERMS): Interaction {
  return { ...i, member: { ...i.member!, permissions: perms } };
}

/** `/roster <sub> member:@Dave ...` */
function rosterOn(sub: string, extra: Opt[] = [], who = DAVE): Interaction {
  const i = command("roster", sub, [{ name: "member", type: 6, value: who.id }, ...extra]);
  i.data!.resolved = { users: { [who.id]: who }, members: { [who.id]: { nick: null } } };
  return asAdmin(i);
}

async function content(res: Response): Promise<string> {
  return (await body(res)).data.content;
}

describe("realNameFrom", () => {
  it.each([
    ["Standish (Alex): Fascist 2", "Alex"],
    ["Opps (Keegan): Dumdum 4", "Keegan"],
    ["( Sam ) the painter", "Sam"],
    ["NoBrackets", null],
    ["Weird (42)", null],
    ["Empty ()", null],
    ["Bob (he/him)", null],
    ["Dave (AFK)", null],
    ["Sam (they)", null],
    ["Kat (🐱)", null],
    ["Mary (Mary Jo O'Neil)", "Mary Jo O'Neil"],
    ["X (one two three four)", null],
    ["Standish (they/them) (Alex)", "Alex"],
    ["Dave (Orks)", null],
    ["Dave (Blood Angels)", null],
    ["Dave (Emperor's Children)", null],
    ["Sam (Necron)", null],
  ])("%s -> %s", (display, name) => expect(realNameFrom(display)).toBe(name));
});

describe("server sync", () => {
  it("adds every human, takes real names from brackets, and never overwrites a name", async () => {
    const f = rosterDeps();
    const pages = [[
      { user: { id: ALEX.id, username: "standish" }, nick: ALEX.nick },
      { user: { id: "100000000000000003", username: "opps", global_name: "Opps (Keegan): Dumdum 4" }, nick: null },
      { user: { id: "100000000000000009", username: "somebot", bot: true } },
    ]];
    const fetcher = (async () => new Response(JSON.stringify(pages.shift() ?? []))) as unknown as typeof fetch;
    const d = { db: f.d1, members: f.members, botToken: "t", guildId: "g1", now: () => NOW, fetcher };

    expect(await syncMembers(d)).toBe(2);
    const all = await f.members.list();
    expect(all.map((m) => [m.realName, m.username, m.displayName])).toEqual([
      ["Alex", "standish", "Standish (Alex): Fascist 2"],
      ["Keegan", "opps", "Opps (Keegan): Dumdum 4"],
    ]);

    await f.members.setRealName(ALEX, "Alexander", "admin", NOW);
    await f.members.syncServer([{ ...ALEX, nick: "Standish (Al): Fascist 3" }], NOW);
    const alex = await f.members.get(ALEX.id);
    expect(alex?.realName).toBe("Alexander");
    expect(alex?.displayName).toBe("Standish (Al): Fascist 3");
  });

  it("reports a missing Server Members intent plainly", async () => {
    const fetcher = (async () => new Response("", { status: 403 })) as unknown as typeof fetch;
    await expect(listGuildMembers("t", "g1", fetcher)).rejects.toThrow("Server Members Intent");
  });

  it("pages through large servers", async () => {
    const page = (start: number, n: number) => Array.from({ length: n }, (_, k) => ({ user: { id: String(start + k), username: `u${start + k}` } }));
    const urls: string[] = [];
    const pages = [page(1, 1000), page(1001, 3)];
    const fetcher = (async (url: string) => { urls.push(url); return new Response(JSON.stringify(pages.shift())); }) as unknown as typeof fetch;
    expect(await listGuildMembers("t", "g1", fetcher)).toHaveLength(1003);
    expect(urls[1]).toContain("after=1000");
  });
});

describe("command registration from the cron", () => {
  it("registers once, then only when commands change", async () => {
    const f = rosterDeps();
    const calls: { url: string; method?: string }[] = [];
    const fetcher = (async (url: string, init?: RequestInit) => { calls.push({ url, method: init?.method }); return new Response("[]"); }) as unknown as typeof fetch;
    const d = { db: f.d1, members: f.members, botToken: "t", applicationId: "app1", guildId: "g1", now: () => NOW, fetcher };
    expect(await syncCommands(d)).toBe(true);
    expect(await syncCommands(d)).toBe(false);
    expect(calls).toEqual([{ url: "https://discord.com/api/v10/applications/app1/guilds/g1/commands", method: "PUT" }]);
  });

  it("does nothing without a bot token", async () => {
    const f = rosterDeps();
    expect(await syncCommands({ db: f.d1, members: f.members, applicationId: "app1", guildId: "g1", now: () => NOW })).toBe("skipped");
  });
});

describe("/roster", () => {
  it("only removes the member's own tidbit, by its #", async () => {
    const f = rosterDeps();
    const a = await f.members.addTidbit(ALEX, "alex's", "admin", "a", NOW);
    expect(a.ok).toBe(true);
    const id = a.ok ? a.id : 0;
    expect(await f.members.removeTidbit(DAVE.id, id, NOW)).toBe(false);
    expect(await f.members.removeTidbit(ALEX.id, id, NOW)).toBe(true);
  });

  it("shows every tidbit's # across pages, even when there are many long ones", async () => {
    const f = rosterDeps();
    for (const source of ["self", "admin", "learned"] as const) {
      for (let n = 0; n < 30; n++) await f.members.addTidbit(ALEX, `${source} ${n} ${"x".repeat(285)}`, source, null, NOW, source === "learned" ? `m${n}` : null);
    }
    const p = await f.members.get(ALEX.id);
    expect(p!.tidbits).toHaveLength(90);
    const { renderProfile } = await import("../src/roster");
    const seen = new Set<number>();
    for (let page = 1; page <= 5; page++) {
      const text = renderProfile(p, "self", page);
      expect(text.length).toBeLessThanOrEqual(2000);
      expect(text).toContain("/me remove");
      for (const t of p!.tidbits) if (text.includes(`\`#${t.id}\``)) seen.add(t.id);
    }
    expect(seen.size).toBe(90);
  });

  it("caps tidbits per member and source", async () => {
    const f = rosterDeps();
    for (let n = 0; n < LIMITS.tidbitsPerMember; n++) expect((await f.members.addTidbit(ALEX, `t${n}`, "admin", "a", NOW)).ok).toBe(true);
    expect(await f.members.addTidbit(ALEX, "one more", "admin", "a", NOW)).toEqual({ ok: false, reason: "full" });
    expect((await f.members.addTidbit(ALEX, "my own", "self", ALEX.id, NOW)).ok).toBe(true);
  });

  it("is refused without Manage Server, even if Discord shows it", async () => {
    const f = rosterDeps();
    const i = asAdmin(rosterOn("add", [{ name: "tidbit", type: 3, value: "x" }]), "0");
    expect(await content(await handle(i, f.deps))).toContain("Only server admins");
    expect(await f.members.get(DAVE.id)).toBeNull();
  });

  it("can't override a name the member set themselves", async () => {
    const f = rosterDeps();
    await f.members.setRealName({ id: DAVE.id, username: DAVE.username }, "Davey", "self", NOW);
    expect(await content(await handle(rosterOn("name", [{ name: "name", type: 3, value: "David" }]), f.deps))).toContain("only they can change it");
    expect((await f.members.get(DAVE.id))?.realName).toBe("Davey");
  });

  it("lists every member on a full page within Discord's limit", async () => {
    const f = rosterDeps();
    const people = Array.from({ length: 30 }, (_, n) => ({ id: `1000000000000001${String(n).padStart(2, "0")}`, username: `u${n}`, nick: `Standish_${n} (Alexander): Fascist **2**` }));
    await f.members.syncServer(people, NOW);
    const { renderList } = await import("../src/roster");
    const text = renderList(await f.members.list());
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text.split("\n")).toHaveLength(31);
  });

  it("is refused when the bot isn't locked to one server", async () => {
    const f = fakeDeps();
    expect(await content(await handle(rosterOn("show"), f.deps))).toContain("ALLOWED_GUILD_ID");
  });

  it("escapes Markdown in names and tidbits", async () => {
    const f = rosterDeps();
    await f.members.addTidbit(ALEX, "loves `plasma", "self", ALEX.id, NOW);
    await f.members.setRealName(ALEX, "**Al__", "self", NOW);
    const { renderProfile } = await import("../src/roster");
    const text = renderProfile(await f.members.get(ALEX.id), "admin");
    expect(text).toContain("loves \\`plasma");
    expect(text).toContain("**\\*\\*Al\\_\\_**");
  });

  it("Administrator counts as admin", async () => {
    const f = rosterDeps();
    const i = asAdmin(rosterOn("name", [{ name: "name", type: 3, value: "Dave" }]), String(ADMINISTRATOR));
    expect(await content(await handle(i, f.deps))).toBe("Saved: Dave.");
  });

  it("adds, shows and removes tidbits, tagged with who added them", async () => {
    const f = rosterDeps();
    await handle(rosterOn("name", [{ name: "name", type: 3, value: "Dave" }]), f.deps);
    await handle(rosterOn("add", [{ name: "tidbit", type: 3, value: "has two skulls" }]), f.deps);
    await handle(rosterOn("add", [{ name: "tidbit", type: 3, value: "paints everything purple" }]), f.deps);
    expect(await content(await handle(rosterOn("add", [{ name: "tidbit", type: 3, value: "Has two skulls" }]), f.deps))).toContain("already on record");

    const shown = await content(await handle(rosterOn("show"), f.deps));
    expect(shown).toContain("**Dave** · Discord: Dave G");
    expect(shown).toContain("`#1` has two skulls (added by an admin)");
    expect((await body(await handle(rosterOn("show"), f.deps))).data.flags).toBe(64);

    await handle(rosterOn("remove", [{ name: "number", type: 4, value: 1 }]), f.deps);
    const p = await f.members.get(DAVE.id);
    expect(p?.tidbits.map((t) => t.text)).toEqual(["paints everything purple"]);
    expect(await content(await handle(rosterOn("remove", [{ name: "number", type: 4, value: 5 }]), f.deps))).toContain("No tidbit");
  });

  it("won't put bots on the roster", async () => {
    const f = rosterDeps();
    expect(await content(await handle(rosterOn("show", [], { ...DAVE, bot: true } as typeof DAVE), f.deps))).toContain("Bots");
  });

  it("sync answers 'thinking' and then reports the count", async () => {
    let synced = false;
    const f = rosterDeps({ syncMembers: async () => { synced = true; return 12; } });
    const res = await body(await handle(asAdmin(command("roster", "sync")), f.deps));
    expect(res).toEqual({ type: ResponseType.DEFERRED_CHANNEL_MESSAGE, data: { flags: 64 } });
    await f.settle();
    expect(synced).toBe(true);
    expect(f.edits.at(-1)?.content).toContain("Synced 12 members");
  });

  it("sync explains a missing intent", async () => {
    const f = rosterDeps({ syncMembers: async () => { throw new Error("Discord refused the member list: turn on Server Members Intent for the app."); } });
    await handle(asAdmin(command("roster", "sync")), f.deps);
    await f.settle();
    expect(f.edits.at(-1)?.content).toContain("Turn on Server Members Intent");
  });

  it("sync says so when there is no bot token", async () => {
    const f = rosterDeps();
    expect(await content(await handle(asAdmin(command("roster", "sync")), f.deps))).toContain("DISCORD_BOT_TOKEN and ALLOWED_GUILD_ID");
  });
});

describe("/me", () => {
  const me = (sub: string, opts: Opt[] = []) => command("me", sub, opts);

  it("shows an empty profile with the ground rules", async () => {
    const f = rosterDeps();
    const text = await content(await handle(me("show"), f.deps));
    expect(text).toContain("I don't know anything about you yet");
    expect(text).toContain("/me remove");
    expect(text).not.toContain("forget");
  });

  it("members add their own name and tidbits", async () => {
    const f = rosterDeps();
    await handle(me("name", [{ name: "name", type: 3, value: "Alice" }]), f.deps);
    await handle(me("add", [{ name: "tidbit", type: 3, value: "rolls ones on command" }]), f.deps);
    const text = await content(await handle(me("show"), f.deps));
    expect(text).toContain("**Alice**");
    expect(text).toContain("`#1` rolls ones on command (added by you)");
  });

  it("there is no /forget-me any more, and its old button wipes nothing", async () => {
    const { commands } = await import("../src/commands");
    expect(commands.map((c) => c.name)).not.toContain("forget-me");
    const f = rosterDeps();
    await handle(me("add", [{ name: "tidbit", type: 3, value: "x" }]), f.deps);
    const res = await body(await handle(interaction({ type: 3, data: { custom_id: "forget:u1" } }), f.deps));
    expect(res.type).toBe(ResponseType.UPDATE_MESSAGE);
    expect(res.data.content).toContain("no longer works");
    expect(await content(await handle(command("forget-me", null), f.deps))).toContain("no longer works");
    expect(await f.members.get("u1")).toMatchObject({ forgotten: false, tidbits: [{ text: "x" }] });
  });

  it("members clear their own name with none, and then admins and the sheet can't refill it", async () => {
    const f = rosterDeps();
    const ALICE = { id: "u1", username: "alice", global_name: "Alice" }; // who `me()` runs as
    await handle(me("name", [{ name: "name", type: 3, value: "Alice" }]), f.deps);
    expect(await content(await handle(me("name", [{ name: "name", type: 3, value: "None" }]), f.deps))).toContain("Cleared");
    expect((await f.members.get("u1"))?.realName).toBeNull();
    expect(await content(await handle(rosterOn("name", [{ name: "name", type: 3, value: "Al" }], ALICE), f.deps))).toContain("cleared their real name themselves");
    // The test member's id isn't a real Discord id, so the row is built by hand rather than read from CSV.
    const json = JSON.stringify([{ id: "u1", name: "Al", tidbits: [], keys: [] }]);
    for (const sql of SHEET_SYNC_SQL) f.raw.prepare(sql).run(json, NOW);
    expect((await f.members.get("u1"))?.realName).toBeNull();
    await handle(me("name", [{ name: "name", type: 3, value: "Alicia" }]), f.deps);
    expect((await f.members.get("u1"))?.realName).toBe("Alicia");
  });

  it("after a wipe, admins, server syncs and announcements can't bring them back, but the member can", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    await f.members.addTidbit(ALEX, "x", "admin", "admin1", NOW);
    await f.members.forget(ALEX.id, NOW);

    expect(await f.members.addTidbit(ALEX, "y", "admin", "admin1", NOW)).toEqual({ ok: false, reason: "forgotten" });
    expect(await f.members.addTidbit(ALEX, "y", "learned", null, NOW, "msg1")).toEqual({ ok: false, reason: "forgotten" });
    expect(await f.members.setRealName(ALEX, "Alex", "admin", NOW)).toEqual({ ok: false, reason: "forgotten" });
    await f.members.syncServer([ALEX], NOW);
    await f.members.seen(ALEX, NOW);
    expect(await f.members.get(ALEX.id)).toMatchObject({ forgotten: true, realName: null, displayName: null });
    expect(await f.members.getMembers([ALEX.id])).toEqual([]);
    expect(await f.members.list()).toEqual([]);

    expect((await f.members.addTidbit(ALEX, "my own words", "self", ALEX.id, NOW)).ok).toBe(true);
    expect(await f.members.get(ALEX.id)).toMatchObject({ forgotten: false, tidbits: [{ text: "my own words", source: "self" }] });
  });

  it("a wipe works for someone the bot never knew, and blocks a later sync", async () => {
    const f = rosterDeps();
    await f.members.forget(ALEX.id, NOW);
    await f.members.syncServer([ALEX], NOW);
    expect(await f.members.getMembers([ALEX.id])).toEqual([]);
  });
});

describe("names stay current", () => {
  it("using the bot refreshes a known member's display name but never creates a row", async () => {
    const f = rosterDeps();
    await handle(command("me", "show"), f.deps);
    await f.settle();
    expect(await f.members.get("u1")).toBeNull();

    await f.members.syncServer([{ id: "u1", username: "alice", nick: "old" }], NOW);
    await handle(command("me", "show"), f.deps);
    await f.settle();
    expect((await f.members.get("u1"))?.displayName).toBe("Alice");
  });
});

describe("getMembers", () => {
  it("returns names and tagged tidbits for the ids asked about", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX, { id: "100000000000000003", username: "opps" }], NOW);
    await f.members.addTidbit(ALEX, "has two skulls", "admin", "a", NOW);
    expect(await f.members.getMembers([ALEX.id, "nobody"])).toEqual([
      { discordId: ALEX.id, humanName: "Alex", displayName: "Standish (Alex): Fascist 2", armies: null, tidbits: [{ text: "has two skulls", source: "admin" }] },
    ]);
  });
});

describe("the admin's Google Sheet", () => {
  const CSV = [
    "Discord ID,Username,Server name,Real name,Tidbit 1,Tidbit 2,Notes (not used by the bot)",
    `${ALEX.id},standish,"Standish (Alex): Fascist 2",Alex,"has two skulls, allegedly","says ""trust me"" a lot",ignore me`,
    "100000000000000003,opps,Opps,,,,",
    "1.00E+17,broken,Broken,Bob,x,,",
    "",
  ].join("\r\n");

  it("parses quoted CSV cells", () => {
    expect(parseCsv('a,"b,c","d ""e""",\n"multi\nline",x')).toEqual([["a", "b,c", 'd "e"', ""], ["multi\nline", "x"]]);
  });

  it("reads ids, names and tidbit columns and flags rows it can't use", () => {
    const { rows, errors } = sheetRows(CSV);
    expect(rows).toEqual([
      { id: ALEX.id, name: "Alex", tidbits: ["has two skulls, allegedly", 'says "trust me" a lot'] },
      { id: "100000000000000003", name: null, tidbits: [] },
    ]);
    expect(errors).toEqual(['Row 4: "1.00E+17" isn\'t a Discord user id.']);
  });

  async function applySheet(f: ReturnType<typeof fakeDeps>, csv: string, at: string) {
    const json = JSON.stringify(await withKeys(sheetRows(csv).rows));
    for (const sql of SHEET_SYNC_SQL) f.raw.prepare(sql).run(json, at);
  }

  it("syncs names and replaces sheet tidbits, leaving other tidbits and forgotten members alone", async () => {
    const f = rosterDeps();
    const OPPS: Who = { id: "100000000000000003", username: "opps", nick: "Opps (Keegan)" };
    const GONE: Who = { id: "100000000000000004", username: "gone" };
    await f.members.syncServer([ALEX, OPPS, GONE], NOW);
    await f.members.addTidbit(ALEX, "my own words", "self", ALEX.id, NOW);
    await f.members.forget(GONE.id, NOW);

    const sheet = CSV + `\r\n${GONE.id},gone,Gone,Ghost,boo\r\n100000000000000099,nobody,Nobody,Nemo,hi`;
    const unmatched = f.raw.prepare(SHEET_UNMATCHED_SQL).all(JSON.stringify(sheetRows(sheet).rows));
    expect(unmatched).toEqual([{ id: "100000000000000099" }]);

    await applySheet(f, sheet, "2026-11-28T01:00:00.000Z");
    expect(await f.members.get("100000000000000099")).toBeNull();
    let alex = await f.members.get(ALEX.id);
    expect(alex?.tidbits.map((t) => [t.text, t.source])).toEqual([
      ["my own words", "self"], ["has two skulls, allegedly", "admin"], ['says "trust me" a lot', "admin"],
    ]);
    // An empty real-name cell leaves the stored name alone.
    expect((await f.members.get(OPPS.id))?.realName).toBe("Keegan");
    expect(await f.members.get(GONE.id)).toMatchObject({ forgotten: true, realName: null, tidbits: [] });

    // Editing the sheet and syncing again replaces, rather than adds to, the sheet's tidbits.
    await applySheet(f, `Discord ID,Real name,Tidbit 1,Tidbit 2\r\n${ALEX.id},Alexander,only this one,MY OWN WORDS`, "2026-11-28T02:00:00.000Z");
    alex = await f.members.get(ALEX.id);
    expect(alex?.realName).toBe("Alexander");
    expect(alex?.tidbits.map((t) => t.text)).toEqual(["my own words", "only this one"]);
  });

  it("keeps sheet tidbit ids stable across syncs and is safe to re-run", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    const csv = `Discord ID,Tidbit 1,Tidbit 2\r\n${ALEX.id},one,two`;
    await applySheet(f, csv, "2026-11-28T01:00:00.000Z");
    const before = (await f.members.get(ALEX.id))!.tidbits.map((t) => t.id);
    await applySheet(f, csv, "2026-11-28T01:00:00.000Z");
    await applySheet(f, `Discord ID,Tidbit 1,Tidbit 2\r\n${ALEX.id},two,three`, "2026-11-28T02:00:00.000Z");
    const after = (await f.members.get(ALEX.id))!.tidbits;
    expect(after.map((t) => t.text)).toEqual(["two", "three"]);
    expect(after[0]!.id).toBe(before[1]);
  });

  it("sheet tidbits don't use up the /roster add limit", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    const cells = Array.from({ length: 30 }, (_, n) => `s${n}`);
    await applySheet(f, `Discord ID,${cells.map((_, n) => `Tidbit ${n}`).join(",")}\r\n${ALEX.id},${cells.join(",")}`, NOW);
    expect((await f.members.addTidbit(ALEX, "from roster", "admin", "a", NOW)).ok).toBe(true);
  });

  it("after a wipe and coming back, the sheet doesn't refill what was wiped", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    const csv = `Discord ID,Real name,Tidbit 1\r\n${ALEX.id},Alexander,embarrassing`;
    await applySheet(f, csv, "2026-11-28T01:00:00.000Z");
    await f.members.forget(ALEX.id, NOW);
    await f.members.addTidbit(ALEX, "paints Ultramarines", "self", ALEX.id, NOW);
    await applySheet(f, csv, "2026-11-28T02:00:00.000Z");
    const alex = await f.members.get(ALEX.id);
    expect(alex?.realName).toBeNull();
    expect(alex?.tidbits.map((t) => t.text)).toEqual(["paints Ultramarines"]);
  });

  it("after a wipe and coming back, server syncs don't refill the name either", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    await f.members.forget(ALEX.id, NOW);
    await f.members.addTidbit(ALEX, "back again", "self", ALEX.id, NOW);
    await f.members.syncServer([ALEX], NOW);
    await applySheet(f, `Discord ID,Real name\r\n${ALEX.id},Alexander`, NOW);
    expect((await f.members.get(ALEX.id))?.realName).toBeNull();
  });

  it("a removed tidbit of any source stays removed, and /roster name beats the sheet", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    const own = await f.members.addTidbit(ALEX, "paints badly", "self", ALEX.id, NOW);
    await f.members.setRealName(ALEX, "Alexandra", "admin", NOW);
    const csv = `Discord ID,Real name,Tidbit 1\r\n${ALEX.id},Alex,Paints Badly`;
    await applySheet(f, csv, NOW);
    await f.members.removeTidbit(ALEX.id, own.ok ? own.id : 0, NOW);
    await applySheet(f, csv, NOW);
    const alex = await f.members.get(ALEX.id);
    expect(alex?.tidbits).toEqual([]);
    expect(alex?.realName).toBe("Alexandra");
    // Only a fingerprint of the removed text is kept.
    expect(JSON.stringify(f.raw.prepare("SELECT * FROM bot_member_tidbit_removals").all())).not.toMatch(/paints/i);
  });

  it("keeps a name the member set themselves, and a sheet tidbit removed in Discord stays removed", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    await f.members.setRealName(ALEX, "Al", "self", NOW);
    const csv = `Discord ID,Real name,Tidbit 1,Tidbit 2,Tidbit 3\r\n${ALEX.id},Alexander,keep,drop me,Drop Me`;
    await applySheet(f, csv, "2026-11-28T01:00:00.000Z");
    let alex = await f.members.get(ALEX.id);
    expect(alex?.realName).toBe("Al");
    expect(alex?.tidbits.map((t) => t.text)).toEqual(["keep", "drop me"]);

    await f.members.removeTidbit(ALEX.id, alex!.tidbits[1]!.id, NOW);
    await applySheet(f, csv, "2026-11-28T02:00:00.000Z");
    alex = await f.members.get(ALEX.id);
    expect(alex?.tidbits.map((t) => t.text)).toEqual(["keep"]);
  });
});

describe("armies", () => {
  const me = (sub: string, opts: Opt[] = []) => command("me", sub, opts);
  const armiesOpt = (value: string): Opt[] => [{ name: "armies", type: 3, value }];

  it("tidies typed lists and leaves off whole armies that don't fit", () => {
    expect(normalizeArmies(" Orks ,necrons;; ORKS\nBlood  Angels ")).toBe("Orks, necrons, Blood Angels");
    expect(normalizeArmies(" , ;")).toBeNull();
    const long = normalizeArmies(Array.from({ length: 40 }, (_, n) => `Army number ${n}`).join(","))!;
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith("Army number " + (long.split(", ").length - 1))).toBe(true);
  });

  it("members set and clear their own, and admins can't override them", async () => {
    const f = rosterDeps();
    const ALICE = { id: "u1", username: "alice", global_name: "Alice" }; // who `me()` runs as
    await handle(me("armies", armiesOpt("Orks, Necrons")), f.deps);
    expect(await content(await handle(me("show"), f.deps))).toContain("Armies: Orks, Necrons");
    expect(await content(await handle(rosterOn("armies", armiesOpt("Tau"), ALICE), f.deps))).toContain("set their armies themselves");

    expect(await content(await handle(me("armies", armiesOpt(" , ;")), f.deps))).toContain("Give at least one army");
    expect((await f.members.get(ALICE.id))?.armies).toBe("Orks, Necrons");
    await handle(me("armies", armiesOpt("none")), f.deps);
    expect((await f.members.get(ALICE.id))?.armies).toBeNull();
    expect(await content(await handle(rosterOn("armies", armiesOpt("Tau"), ALICE), f.deps))).toContain("cleared their armies themselves");
  });

  it("admins set them, they show in /roster show, and announcements get them", async () => {
    const f = rosterDeps();
    expect(await content(await handle(rosterOn("armies", armiesOpt("Space Marines, Orks")), f.deps))).toContain("Saved");
    expect(await content(await handle(rosterOn("show"), f.deps))).toContain("Armies: Space Marines, Orks");
    expect((await f.members.getMembers([DAVE.id]))[0]?.armies).toBe("Space Marines, Orks");
  });

  it("a wipe clears them and a later admin write is refused", async () => {
    const f = rosterDeps();
    await f.members.setArmies({ id: DAVE.id, username: DAVE.username }, "Orks", "admin", NOW);
    await f.members.forget(DAVE.id, NOW);
    expect((await f.members.get(DAVE.id))?.armies).toBeNull();
    expect(await f.members.setArmies({ id: DAVE.id, username: DAVE.username }, "Tau", "admin", NOW)).toEqual({ ok: false, reason: "forgotten" });
    // Clearing doesn't bring a forgotten member back; setting them does.
    await f.members.setArmies({ id: DAVE.id, username: DAVE.username }, null, "self", NOW);
    expect((await f.members.get(DAVE.id))?.forgotten).toBe(true);
    await f.members.setArmies({ id: DAVE.id, username: DAVE.username }, "Tau", "self", NOW);
    expect(await f.members.get(DAVE.id)).toMatchObject({ forgotten: false, armies: "Tau" });
  });

  describe("from the sheet", () => {
    async function applySheet(f: ReturnType<typeof fakeDeps>, csv: string, at = NOW) {
      const json = JSON.stringify(await withKeys(sheetRows(csv).rows));
      for (const sql of SHEET_SYNC_SQL) f.raw.prepare(sql).run(json, at);
    }
    const OPPS: Who = { id: "100000000000000003", username: "opps" };
    const KAT: Who = { id: "100000000000000004", username: "kat" };

    it("reads an Armies column, or Army 1..n columns", () => {
      expect(sheetRows(`Discord ID,Armies\r\n${ALEX.id},"Orks, Tau"\r\n${OPPS.id},`).rows).toEqual([
        { id: ALEX.id, name: null, tidbits: [], armies: "Orks, Tau" },
        { id: OPPS.id, name: null, tidbits: [], armies: null },
      ]);
      expect(sheetRows(`Discord ID,Army 1,Army 2\r\n${ALEX.id},Orks,Necrons`).rows[0]?.armies).toBe("Orks, Necrons");
      expect(sheetRows(`Discord ID,Army,Armies list link\r\n${ALEX.id},Orks,https://x`).rows[0]?.armies).toBe("Orks");
      expect(sheetRows(`Discord ID,Armies\r\n${ALEX.id},None`)).toEqual({ rows: [{ id: ALEX.id, name: null, tidbits: [], armies: null }], errors: [] });
      expect(sheetRows(`Discord ID,Armies played,Army notes\r\n${ALEX.id},Orks,"loses a lot, https://x"`).rows[0]?.armies).toBe("Orks");
      expect(sheetRows(`Discord ID,Tidbit 1\r\n${ALEX.id},x`).rows[0]).not.toHaveProperty("armies");
    });

    it("fills armies, clears ones the sheet set, and leaves member- and admin-set armies alone", async () => {
      const f = rosterDeps();
      await f.members.syncServer([ALEX, OPPS, KAT], NOW);
      await f.members.setArmies(OPPS, "Custodes", "self", NOW);
      await f.members.setArmies(KAT, "Drukhari", "admin", NOW);
      await applySheet(f, `Discord ID,Armies\r\n${ALEX.id},Orks\r\n${OPPS.id},Tau\r\n${KAT.id},Eldar`);
      expect((await f.members.list()).map((m) => [m.username, m.armies])).toEqual([
        ["standish", "Orks"], ["kat", "Drukhari"], ["opps", "Custodes"],
      ]);
      // A sheet without the column changes nothing; an empty cell clears what the sheet set.
      await applySheet(f, `Discord ID,Tidbit 1\r\n${ALEX.id},x`);
      expect((await f.members.get(ALEX.id))?.armies).toBe("Orks");
      await applySheet(f, `Discord ID,Armies\r\n${ALEX.id},`);
      expect((await f.members.get(ALEX.id))?.armies).toBeNull();
      // Filling the cell again sets them again.
      await applySheet(f, `Discord ID,Armies\r\n${ALEX.id},Votann`);
      expect((await f.members.get(ALEX.id))?.armies).toBe("Votann");
      // Deleting the row clears what the sheet set.
      await applySheet(f, `Discord ID,Armies\r\n${OPPS.id},Tau`);
      expect((await f.members.get(ALEX.id))?.armies).toBeNull();
      expect((await f.members.get(OPPS.id))?.armies).toBe("Custodes");
      await applySheet(f, `Discord ID,Armies\r\n${ALEX.id},Votann`);
      // An admin clearing them in Discord sticks: the sheet doesn't put them back.
      await handle(rosterOn("armies", [{ name: "armies", type: 3, value: "none" }], { id: ALEX.id, username: "standish", global_name: "Standish" }), f.deps);
      await applySheet(f, `Discord ID,Armies\r\n${ALEX.id},Votann`);
      expect((await f.members.get(ALEX.id))?.armies).toBeNull();
    });

    it("never refills armies after a wipe", async () => {
      const f = rosterDeps();
      await f.members.syncServer([ALEX], NOW);
      await f.members.forget(ALEX.id, NOW);
      await f.members.addTidbit(ALEX, "back again", "self", ALEX.id, NOW);
      await applySheet(f, `Discord ID,Armies\r\n${ALEX.id},Orks`);
      expect(await f.members.get(ALEX.id)).toMatchObject({ forgotten: false, armies: null });
    });
  });
});

describe("/roster forget", () => {
  it("asks first, only an admin in this server can confirm, and it wipes everything", async () => {
    const f = rosterDeps();
    await f.members.syncServer([ALEX], NOW);
    await f.members.addTidbit(ALEX, "x", "admin", "a", NOW);
    const prompt = await body(await handle(rosterOn("forget", [], { id: ALEX.id, username: "standish", global_name: "Standish" }), f.deps));
    expect(prompt.data.flags).toBe(64);
    const button = prompt.data.components[0].components[0].custom_id;
    expect(button).toBe(`rforget:${ALEX.id}`);

    const click = (over: Partial<Interaction> = {}) => interaction({ type: 3, data: { custom_id: button }, ...over });
    expect(await content(await handle(click(), f.deps))).toContain("Only server admins");
    expect(await content(await handle(asAdmin(click({ guild_id: "elsewhere" })), f.deps))).not.toContain("Done");
    expect((await f.members.get(ALEX.id))?.tidbits).toHaveLength(1);

    const res = await body(await handle(asAdmin(click()), f.deps));
    expect(res.type).toBe(ResponseType.UPDATE_MESSAGE);
    expect(await f.members.get(ALEX.id)).toMatchObject({ forgotten: true, realName: null, tidbits: [] });
  });

  it("/roster name won't save the word none as a name", async () => {
    const f = rosterDeps();
    expect(await content(await handle(rosterOn("name", [{ name: "name", type: 3, value: "none" }]), f.deps))).toContain("can't be cleared");
    expect(await f.members.get(DAVE.id)).toBeNull();
  });
});
