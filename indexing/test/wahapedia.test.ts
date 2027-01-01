import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bodySize, chunkPages } from "../../workers/ingest/src/chunk";
import {
  CORE_RULES_URL, EXPORT_FILES, RULES_APPENDIX_URL, buildFactionDocs, coreRulesPage, cutAtNames, enhancementWeapons, errataIso, factionPages, fromMarkdown, htmlToLines,
  missionPages, parseArmyRules, parseCoreRulesPage, parseCsv, parseMissionPage, parseRulesAppendixPage, rulesAppendixPage, slugify, toMarkdown, versionFor, weaponEnhancements,
  type Export,
} from "../wahapedia";
import { docLoader, docPath, reconcile, syncWahapedia, type Manifest, type WahaStore } from "../wahapediaSync";

// Made-up rows in the export's format (no real rules text).
const csv = (header: string, rows: string[][]) => [header + "|", ...rows.map((r) => r.join("|") + "|")].join("\r\n") + "\r\n";
const R = "https://wahapedia.ru/wh40k11ed";

const files: Record<string, string> = {
  Factions: csv("id|name|link", [["XX", "Test Marines", `${R}/factions/test-marines`], ["YY", "Other Folk", `${R}/factions/other-folk`]]),
  Source: csv("id|name|type|edition|version|errata_date|errata_link", [
    ["1", "Test Marines", "Faction Pack", "11", "1.2", "14.10.2026 0:00:00", ""],
    ["2", "Test Marines (Warhammer Legends)", "Faction Pack", "11", "", "01.01.0001 0:00:00", ""],
  ]),
  Detachments: csv("id|faction_id|name|legend|type|dp|force_disposition", [
    ["D1", "XX", "Hammer Host", "<p class=\"ShowFluff\">Fluff</p>", "", "2", "Take and Hold"],
    ["D2", "XX", "Ship Squad", "", "Boarding Actions", "", ""],
  ]),
  Detachment_abilities: csv("id|faction_id|name|legend|description|detachment|detachment_id", [
    ["A1", "XX", "Hammer Blow", "", "Friendly units get <b>+1</b> to wound.<ul><li>One</li><li>Two</li></ul>", "Hammer Host", "D1"],
  ]),
  Stratagems: csv("faction_id|name|id|type|cp_cost|legend|turn|phase|detachment|detachment_id|description", [
    ["XX", "BIG SWING", "S1", "Hammer Host – Battle Tactic Stratagem", "1", "", "Your turn", "Fight phase", "Hammer Host", "D1", "<b>WHEN:</b> Fight phase.<br><br><b>EFFECT:</b> Hit harder."],
    ["XX", "BOARD IT", "S2", "Boarding Actions – Strategic Ploy Stratagem", "1", "", "Your turn", "Any phase", "Hammer Host", "D1", "Board."],
  ]),
  Enhancements: csv("faction_id|name|id|cost|detachment|detachment_id|upgrade|legend|description|support_leader", [
    ["XX", "Shiny Helm", "E1", "20", "Hammer Host", "D1", "false", "", "Bearer has a 4+ save.", "LEADER: Captain model only."],
  ]),
  Abilities: csv("id|name|legend|faction_id|description", [
    ["F1", "Oath of Testing", "", "XX", "Re-roll hit rolls against one target."],
    ["C1", "Deep Strike", "", "", "Core text."],
  ]),
  Datasheets: csv("id|name|faction_id|source_id|legend|role|loadout|transport|virtual|is_support|leader_head|leader_footer|damaged_w|damaged_description|link", [
    ["U1", "Test Squad", "XX", "1", "", "Battleline", "<b>Every model is equipped with:</b> 1 bolt rifle.", "", "false", "false", "", "", "", "", `${R}/factions/test-marines/Test-Squad`],
    ["U2", "Test Captain", "XX", "1", "", "Characters", "", "", "false", "false", "", "", "1-3", "-1 to hit.", `${R}/factions/test-marines/Test-Captain`],
    ["U3", "Old Squad", "XX", "2", "", "", "", "", "false", "false", "", "", "", "", `${R}/factions/test-marines/Old-Squad`],
  ]),
  Datasheets_abilities: csv("datasheet_id|line|ability_id|model|name|description|type|parameter", [
    ["U1", "2", "F1", "", "", "", "Faction", ""],
    ["U1", "1", "C1", "", "", "", "Core", ""],
    ["U1", "3", "", "", "Steady Aim", "Re-roll ones.", "Datasheet", ""],
  ]),
  Datasheets_keywords: csv("datasheet_id|keyword|model|is_faction_keyword", [["U1", "Infantry", "", "false"], ["U1", "Test Marines", "", "true"]]),
  Datasheets_models: csv("datasheet_id|line|name|M|T|Sv|inv_sv|inv_sv_descr|W|Ld|OC|base_size|base_size_descr", [
    ["U1", "1", "Tester", "6\"", "4", "3+", "-", "", "2", "6+", "2", "32mm", ""],
    ["U2", "1", "Test Captain", "6\"", "4", "3+", "4", "", "5", "6+", "1", "40mm", ""],
  ]),
  Datasheets_options: csv("datasheet_id|line|button|description", [["U1", "1", "•", "1 model can take a <b>flamer</b>."]]),
  Datasheets_wargear: csv("datasheet_id|line|line_in_wargear|dice|name|description|range|type|A|BS_WS|S|AP|D", [
    ["U1", "2", "1", "", "Chainsword", "", "Melee", "Melee", "3", "3", "4", "-1", "1"],
    ["U1", "1", "1", "", "Bolt rifle", "ASSAULT, HEAVY", "24\"", "Ranged", "2", "3", "4", "-1", "1"],
  ]),
  Datasheets_unit_composition: csv("datasheet_id|line|description", [["U1", "1", "5-10 Tester models"]]),
  Datasheets_leader: csv("leader_id|attached_id", [["U2", "U1"]]),
};
const exportOf = (f = files): Export => Object.fromEntries(Object.entries(EXPORT_FILES).map(([k, file]) => [k, parseCsv(f[file] ?? "")])) as Export;

describe("parseCsv", () => {
  it("reads the header and rows, dropping the trailing separator", () => {
    expect(parseCsv("﻿id|name|\r\n1|One|\r\n2|Two|\r\n")).toEqual([{ id: "1", name: "One" }, { id: "2", name: "Two" }]);
  });

  it("joins a row whose field has a line break", () => {
    expect(parseCsv("id|text|\r\n1|line one\nline two|\r\n")).toEqual([{ id: "1", text: "line one\nline two" }]);
  });
});

describe("htmlToLines", () => {
  it("turns lists into bullets and drops fluff and markup", () => {
    expect(htmlToLines('<p class="ShowFluff legend">Fluff</p>Do <b>this</b> &amp; that:<ul><li>One</li><li>Two</li></ul>')).toEqual(["Do this & that:", "• One", "• Two"]);
  });
});

describe("errataIso and slugify", () => {
  it("reads Wahapedia dates and ignores its no-errata date", () => {
    expect(errataIso("14.10.2026 0:00:00")).toBe("2026-10-14");
    expect(errataIso("01.01.0001 0:00:00")).toBeNull();
  });

  it("gives factions with odd links their own folders", () => {
    const odd = { ...files, Factions: csv("id|name|link", [["XX", "Test Marines", "http://elsewhere/x/"], ["YY", "Other Folk", ""]]),
      Abilities: files.Abilities + "F2||Other rule||YY|Text.|\r\n".replace("F2||Other rule||YY", "F2|Other rule||YY") };
    const paths = buildFactionDocs(exportOf(odd)).filter((d) => d.objectId.startsWith("wp::army::")).map((d) => d.path).sort();
    expect(paths).toEqual(["other-folk-yy/army-rules.md", "test-marines-xx/army-rules.md"]);
  });

  it("makes safe file names", () => {
    expect(slugify("Ûthar the Destined")).toBe("uthar-the-destined");
    expect(slugify("../../etc")).toBe("etc");
  });
});

describe("buildFactionDocs", () => {
  const docs = buildFactionDocs(exportOf());
  const byId = new Map(docs.map((d) => [d.objectId, d]));

  it("makes army rules, detachment and datasheet documents, skipping Boarding Actions and Legends", () => {
    expect([...byId.keys()].sort()).toEqual(["wp::army::XX", "wp::det::D1", "wp::unit::U1", "wp::unit::U2"]);
    expect(byId.get("wp::det::D1")).toMatchObject({ title: "Wahapedia: Test Marines - Hammer Host", url: `${R}/factions/test-marines`, errataDate: "2026-10-14" });
    expect(byId.get("wp::unit::U1")!.url).toBe(`${R}/factions/test-marines/Test-Squad`);
  });

  it("reads the Legends datasheets of the armies whose Legends are in the app, and says so", () => {
    const legends = buildFactionDocs(exportOf({ ...files, Source: files.Source!.replace("Test Marines (Warhammer Legends)", "Space Marines (Warhammer Legends)") }));
    expect(toMarkdown(legends.find((d) => d.objectId === "wp::unit::U3")!)).toMatch(/ - Old Squad \(Warhammer Legends\) [\s\S]*This is a Warhammer Legends datasheet\./);
  });

  it("says which datasheets stand for their Chaos version too", () => {
    const docs = buildFactionDocs(exportOf({ ...files, Abilities: files.Abilities!.replace("Oath of Testing", "Titanicus Traitoris") }));
    expect(toMarkdown(docs.find((d) => d.objectId === "wp::unit::U1")!)).toContain("Also the datasheet of the Chaos Test Squad: a TITANICUS TRAITORIS model");
  });

  it("writes the detachment's rule, enhancements and stratagems under their own headings", () => {
    const md = toMarkdown(byId.get("wp::det::D1")!);
    expect(md).toContain("### Detachment: Hammer Host\nForce Disposition: Take and Hold. Detachment Points: 2.");
    expect(md).toContain("### Detachment rule: Hammer Blow\nFriendly units get +1 to wound.\n• One\n• Two");
    expect(md).toContain("### Enhancement: Shiny Helm (20 pts)\nLEADER: Captain model only.\nBearer has a 4+ save.");
    expect(md).toContain("### Stratagem: BIG SWING (1CP)\nHammer Host – Battle Tactic Stratagem, Your turn, Fight phase\nWHEN: Fight phase.\nEFFECT: Hit harder.");
    expect(md).not.toContain("BOARD IT");
    expect(md).not.toContain("Fluff");
  });

  it("writes a datasheet's profiles, weapons, abilities and who can lead it", () => {
    const md = toMarkdown(byId.get("wp::unit::U1")!);
    expect(md).toContain('### Test Squad\nTester: M 6", T 4, Sv 3+, W 2, Ld 6+, OC 2; base 32mm\nKeywords: Infantry\nFaction keywords: Test Marines');
    expect(md).toContain('### Wargear\nBolt rifle: Range 24", A 2, BS 3+, S 4, AP -1, D 1 [ASSAULT, HEAVY]\nChainsword: Melee, A 3, WS 3+, S 4, AP -1, D 1');
    expect(md).toContain("### Abilities\nSteady Aim: Re-roll ones.\nCore: Deep Strike\nFaction: Oath of Testing");
    expect(md).toContain("Wargear option: 1 model can take a flamer.");
    expect(md).toContain("Can be led by: Test Captain.");
    const captain = toMarkdown(byId.get("wp::unit::U2")!);
    expect(captain).toContain("invulnerable save 4+");
    expect(captain).toContain("Leader: this model can be attached to Test Squad.");
    expect(captain).toContain("Damaged (1-3): -1 to hit.");
  });

  it("chunks one heading at a time, with the heading as the citation section", () => {
    const page = { page: 1, lines: byId.get("wp::det::D1")!.lines };
    const { chunks } = chunkPages("wp::det::D1", "v1", [page], bodySize([page]), null);
    expect(chunks.map((c) => c.heading)).toEqual(["Detachment: Hammer Host", "Detachment rule: Hammer Blow", "Enhancement: Shiny Helm (20 pts)", "Stratagem: BIG SWING (1CP)"]);
  });
});

describe("Markdown", () => {
  it("round-trips, escaping body lines that look like headings or comments", () => {
    const lines = [{ text: "Heading", size: 14 }, { text: "# not a heading", size: 10 }, { text: "<!-- not a comment", size: 10 }, { text: "\\slash", size: 10 }];
    const md = toMarkdown({ objectId: "wp::army::XX", title: "T", url: "u", path: "x.md", lines, errataDate: null });
    expect(fromMarkdown(md)).toEqual(lines);
  });
});

const missionHtml = `<html><body><div>Contents</div><h1 class="page_header">Mission Deck 2026-27</h1><div>Books Contents FAQ</div>
  <h2 id="Books" class="outline_header_book">Books</h2><table><tr><td>Mission Deck</td></tr></table>
  <h3 class="outline_header_book">FAQ</h3><div class="faq"><table><tr><td class="faq_Q">Q:</td><td><i>Can I do the thing?</i></td></tr><tr><td class="faq_A">A:</td><td><div>Yes.</div></td></tr></table></div>
  <h3 class="outline_header">Chapter Approved Battles</h3><div>Battles go like this, in order.</div><div>1</div><h3>Muster Armies</h3><div>Muster as the Core Rules say.</div>
  <h3 class="outline_header mission_header">Mission Generator</h3><div>Pick things</div><select><option>A</option></select>
  <h2 id="Primary-Mission-deck">Primary Mission deck</h2>
  ${Array.from({ length: 12 }, (_, i) => `<div class="cgCardCA7"><div class="ca7Head"><div class="ca7HeadText"><div class="ca7Name">CARD ${i}</div><div class="ca7Type">Primary Mission</div></div></div><p class="ShowFluff ca7Legend">Fluff ${i}</p><div class="ca7Body"><div class="caPmHdr">ANY BATTLE ROUND</div><div class="caPmScore"><span>OR</span><span>For each objective.</span><span class="caPmVP">${i}VP</span></div></div><div class="ca7FdOpp"><div class="ca7FdLbl">Opponent</div></div></div>`).join("")}
  <script>var x = "<h2>nope</h2>";</script>
  <!--noindex--><div class="tooltip_templates"><h3>FAQ</h3>hidden</div></body></html>`;

describe("parseMissionPage", () => {
  const doc = parseMissionPage(`${R}/the-rules/mission-deck-2026-27`, missionHtml)!;
  const md = toMarkdown(doc);

  it("keeps the sequence, FAQ and cards, and drops furniture, the generator and fluff", () => {
    expect(doc).toMatchObject({ objectId: "wp::mission::mission-deck-2026-27", title: "Wahapedia: Mission Deck 2026-27", path: "missions/mission-deck-2026-27.md" });
    expect(md).toContain("### FAQ\nQ: Can I do the thing?\nA: Yes.");
    expect(md).toContain("### Chapter Approved Battles\nBattles go like this, in order.\n### Chapter Approved Battles: Muster Armies\nMuster as the Core Rules say.");
    expect(md).toContain("### Primary Mission deck: CARD 3\nPrimary Mission\nANY BATTLE ROUND\nOR For each objective. 3VP");
    for (const gone of ["Contents", "Books", "Mission Generator", "Pick things", "Fluff", "Opponent", "nope", "hidden", "\n1\n"]) expect(md).not.toContain(gone);
  });

  it("finds the newest mission deck in the site map", () => {
    const map = `<urlset><url><loc>${R}/the-rules/mission-deck-2025-26</loc><lastmod>a</lastmod></url><url><loc>${R}/the-rules/mission-deck-2026-27</loc><lastmod>b</lastmod></url><url><loc>${R}/the-rules/core-rules</loc></url></urlset>`;
    expect(missionPages(map)).toEqual([{ url: `${R}/the-rules/mission-deck-2026-27`, lastmod: "b" }]);
  });
});

// Made-up text in the layout of Wahapedia's Core Rules page: an official section (skipped), then the app-only ones.
const coreHtml = `<html><body><div class="tooltip_templates">top tips</div><h1>Core Rules</h1><div>Contents 24 Core Abilities 25 Muster Armies</div>
  <h2 id="Core-Abilities" class="outline_header">Core Abilities <div class="h_number_red">24</div></h2><div>Official PDF text.</div>
  <a name="Muster-Armies"></a><h2 id="Muster-Armies" class="outline_header">Muster Armies <div class="h_number_red">25</div></h2><p class="legend">Build an army.</p>
  <div class="Columns2"><h3 id="Pick-Size">Pick Size <span class="h_number">25.03</span></h3>Pick a size.<br><br>
  <div><table><tbody><tr><td><table class="customTable"><tbody>
    <tr><td>SIZE</td><td>Points</td><td>Shiny&shy;Thing Cap</td></tr>
    <tr><td><b>SMALL</b></td><td>500</td><td>1</td></tr><tr><td><b>BIG</b></td><td>900</td><td>5</td></tr>
  </tbody></table></td></tr></tbody></table></div><br>* A footnote.<p class="ShowFluff">Lore here.</p>
  <!--noindex--><span>open marker</span> <!--noindex--><div class="ad"><h2 id="sponsor">Sponsored</h2><h3>Advert</h3>Buy now</div><!--/noindex-->
  <h3 id="Fill-Roster">Fill Roster <span class="h_number">25.04</span></h3>Fill it.<ul><li>Not past the cap (<a href="#Pick-Size">25.03</a>).</li></ul>
  <div class="faqErrataSpoiler">Each <span class="tt">Shiny Thing</span>s cap counts.<div class="faqErrataHead"><h3>FAQ</h3><div><span class="FaqErrataToggleText">Show</span></div></div><div class="faqErrataSpoilerBody">
    <div class="faq"><table><tr class="faq_Q_line"><td class="faq_Q">Q:</td><td><i>Can I have <b><span class="tt">two</span></b>?</i></td></tr><tr><td class="faq_A">A:</td><td><div>No.</div></td></tr></tbody></table></div></div></div>
  <h3 id="Pick-Shiny">Pick Shiny Things</h3>One per unit.</div>
  <h2 id="Rules-Appendix" class="outline_header">Rules Appendix</h2><div>Appendix text from the PDF.</div>
  <script>var x = "<h3>nope</h3>";</script>
  <!--noindex--><div class="tooltip_templates"><h3>hidden</h3>hidden text</div></body></html>`;

describe("parseCoreRulesPage", () => {
  const doc = parseCoreRulesPage(CORE_RULES_URL, coreHtml)!;
  const md = toMarkdown(doc);

  it("reads only the app-only sections, with section numbers in the headings", () => {
    expect(doc).toMatchObject({ objectId: "wp::rules::core-rules-app-only", path: "rules/core-rules-app-only.md", url: CORE_RULES_URL });
    expect(md).toContain("### 25 Muster Armies\nBuild an army.\n### 25.03 Pick Size\nPick a size.");
    expect(md).toContain("* A footnote.\nopen marker\n### 25.04 Fill Roster\nFill it.\n• Not past the cap (25.03).");
    for (const gone of ["Official PDF text", "Contents", "Show", "nope", "hidden", "Lore", "Advert", "Buy now", "Appendix", "top tips", "Sponsored", "noindex"]) expect(md).not.toContain(gone);
  });

  it("writes each table row with its column names, so a number is never read out of context", () => {
    expect(md).toContain("SMALL: Points 500, ShinyThing Cap 1\nBIG: Points 900, ShinyThing Cap 5\n* A footnote.");
  });

  it("leaves a table without a header row as plain rows, and keeps a layout table's headings and lists", () => {
    const page = (table: string) => toMarkdown(parseCoreRulesPage(CORE_RULES_URL, `<h2 id="Muster-Armies">Muster Armies <div class="h_number_red">25</div></h2>${table}<p>a</p><p>b</p><p>c</p><p>d</p>`)!);
    expect(page("<table><tr><td>Small</td><td>500</td></tr><tr><td>Big</td><td>900</td></tr></table>")).toContain("Small 500\nBig 900");
    expect(page("<table><tr><td>Size</td><td>Points</td></tr><tr><td>&lt;Small&gt; &amp; co</td><td>500</td></tr></table>")).toContain("<Small> & co: Points 500");
    expect(page("<table><tr><td>Size</td><td>Shiny<br>Cap</td></tr><tr><td colspan=2>A note</td></tr><tr><td>Small</td><td>2</td></tr></table>"))
      .toContain("A note\nSmall: Shiny Cap 2");
    expect(page("<table><tr><td>Size</td><td colspan=2>Caps</td></tr><tr><td>Small</td><td>2</td><td>3</td></tr></table>")).toContain("Size Caps\nSmall 2 3");
    const faq = '<div class="faq"><table><tr><td class="faq_Q">Q:</td><td>Why?</td></tr><tr><td class="faq_A">A:</td><td>Because.</td></tr></table></div>';
    expect(page(`<table><tr><td>Rule one.</td><td>Rule two.</td></tr><tr><td>${faq}</td><td></td></tr></table>`)).toContain("Rule one.\nRule two.\nQ: Why?\nA: Because.");
    const layout = page('<table><tr><td><h3>Step <span class="h_number">25.09</span></h3>Do it.<ul><li>One</li></ul></td><td>Other<br>column</td></tr><tr><td>x</td><td>y</td></tr></table>');
    expect(layout).toContain("### 25.09 Step\nDo it.\n• One\nOther\ncolumn");
  });

  it("doesn't split keywords from their endings", () => {
    expect(md).toContain("Each Shiny Things cap counts.");
  });

  it("files the FAQ and unnumbered steps under the numbered section before them", () => {
    expect(md).toContain("### 25.04 Fill Roster: FAQ\nQ: Can I have two?\nA: No.");
    expect(md).toContain("### 25.04 Fill Roster: Pick Shiny Things\nOne per unit.");
  });

  it("chunks one section at a time, with the numbered heading as the citation section", () => {
    const page = { page: 1, lines: doc.lines };
    const { chunks } = chunkPages(doc.objectId, "v1", [page], bodySize([page]), null);
    expect(chunks.map((c) => c.heading)).toEqual(["25 Muster Armies", "25.03 Pick Size", "25.04 Fill Roster", "25.04 Fill Roster: FAQ", "25.04 Fill Roster: Pick Shiny Things"]);
  });

  it("gives nothing when the page no longer has the sections", () => {
    expect(parseCoreRulesPage(CORE_RULES_URL, coreHtml.replace(/Muster-Armies/g, "Renamed"))).toBeNull();
  });

  it("finds the page in the site map, or falls back to its address", () => {
    expect(coreRulesPage(`<urlset><url><loc>${R}/the-rules/core-rules</loc><lastmod>c</lastmod></url></urlset>`)).toEqual({ url: CORE_RULES_URL, lastmod: "c" });
    expect(coreRulesPage("<urlset></urlset>")).toEqual({ url: CORE_RULES_URL, lastmod: null });
  });
});

// Made-up entries in the layout of Wahapedia's Rules Appendix page (enough of them to pass the size check).
const filler = Array.from({ length: 60 }, (_, i) =>
  `<a name="E${i}"></a><h3 id="E${i}" style="display:flex">Filler Entry ${i} <span class="h_number">09.${String(10 + (i % 80)).padStart(2, "0")}.${String(i + 1).padStart(2, "0")}</span></h3>Filler rule ${i}.<br><br>More of rule ${i}.<div><br></div>`).join("");
const appendixHtml = `<html><body><div class="tooltip_templates"><h3>Top tip <span class="h_number">01.01.09</span></h3>tip text</div><h1>Rules Appendix</h1>
  <h2 id="Books" class="outline_header_book">Books</h2><div>Book list</div>
  <h2 id="Units-and-Models">Units and Models</h2>
  <a name="Big-Toughness"></a><h3 id="Big-Toughness" style="display:flex">Mixed Sizes <span class="h_number">05.02.01</span></h3>When models differ, pick one:<br><ul><li>If <b><a href="/x">attached</a></b>, use the bodyguard's.</li><li>Otherwise the biggest.</li></ul><div><br></div>
  <h3 id="Mods" style="display:flex">Changes <span class="h_number">02.02.01</span></h3><h3 id="What">What are Changes?</h3>A change is a change.<br><br><div class="redExample"><b>Example:</b> +1 is a change.</div>
  <div class="faqErrataSpoiler"><div class="faqErrataHead"><h3>FAQ</h3><div><span class="FaqErrataToggleText">Show</span></div></div><div class="faqErrataSpoilerBody">
    <div class="faq"><table><tr class="faq_Q_line"><td class="faq_Q">Q:</td><td><i>Twice?</i></td></tr><tr><td class="faq_A">A:</td><td><div>Once.</div></td></tr></table></div></div></div>
  <div class="noprint page_breaker_ads"><div id="ezoic-pub-ad-placeholder-124"> </div><script>ezstandalone.cmd.push(function() {})</script></div>
  <h3 id="Attack-Sequence" class="outline_header">Attack Sequence</h3><div>Section intro that isn't an entry.</div>
  <h3 id="Step" style="display:flex">Step heading <span class="h_number">05.02</span></h3>Not an entry either.
  ${filler}
  <h2 id="Universal-Rules-Updates">Universal Rules Updates</h2><h3 id="CP">Modifying a Stratagem's CP Cost</h3>Official update text.
  <!--noindex--><div class="tooltip_templates"><span><div class="tooltip_header">05.02.01 Mixed Sizes</div>hidden copy</span></div></body></html>`;

describe("parseRulesAppendixPage", () => {
  const doc = parseRulesAppendixPage(RULES_APPENDIX_URL, appendixHtml)!;
  const md = toMarkdown(doc);

  it("reads each numbered entry as its own section, with its steps and FAQ under it", () => {
    expect(doc).toMatchObject({ objectId: "wp::rules::rules-appendix", path: "rules/rules-appendix.md", url: RULES_APPENDIX_URL });
    expect(md).toContain("### 05.02.01 Mixed Sizes\nWhen models differ, pick one:\n• If attached, use the bodyguard's.\n• Otherwise the biggest.\n### 02.02.01 Changes: What are Changes?");
    expect(md).toContain("A change is a change.\nExample: +1 is a change.\n### 02.02.01 Changes: FAQ\nQ: Twice?\nA: Once.\n### 09.10.01 Filler Entry 0");
  });

  it("leaves out what isn't an entry: chapter titles, section intros, official updates, tooltips and ads", () => {
    for (const gone of ["Book list", "Section intro", "Not an entry", "Official update", "tip text", "hidden copy", "ezstandalone", "Show"]) expect(md).not.toContain(gone);
    expect(md).toContain("### 09.69.60 Filler Entry 59\nFiller rule 59.\nMore of rule 59.\n");
  });

  it("chunks one entry at a time, with its number in the heading", () => {
    const page = { page: 1, lines: doc.lines };
    const { chunks } = chunkPages(doc.objectId, "v1", [page], bodySize([page]), null);
    expect(chunks.slice(0, 4).map((c) => c.heading)).toEqual(["05.02.01 Mixed Sizes", "02.02.01 Changes: What are Changes?", "02.02.01 Changes: FAQ", "09.10.01 Filler Entry 0"]);
  });

  it("gives nothing when the entries are gone, or far more than an appendix's worth of text is found", () => {
    expect(parseRulesAppendixPage(RULES_APPENDIX_URL, appendixHtml.replace(/h_number/g, "number"))).toBeNull();
    expect(parseRulesAppendixPage(RULES_APPENDIX_URL, appendixHtml.replace(filler, ""))).toBeNull();
    expect(parseRulesAppendixPage(RULES_APPENDIX_URL, appendixHtml.replace(filler, filler.repeat(30)))).toBeNull();
  });

  it("finds the page in the site map, or falls back to its address", () => {
    expect(rulesAppendixPage(`<urlset><url><loc>${R}/the-rules/rules-appendix/</loc><lastmod>d</lastmod></url></urlset>`)).toEqual({ url: RULES_APPENDIX_URL, lastmod: "d" });
    expect(rulesAppendixPage("<urlset></urlset>")).toEqual({ url: RULES_APPENDIX_URL, lastmod: null });
  });
});

// An enhancement box and its weapon table in the layout of a Wahapedia faction page (made-up weapons).
const enhancementBox = (name: string, weapons: string, after = "") =>
  `<div class="BreakInsideAvoid"><table max-width="480px"><tbody><tbody><tr><td class="td_w"><ul class="EnhancementsPts"><li><span>${name}</span> <span>30 pts</span></li></ul>` +
  `<p class="ShowFluff legend2">Fluff.</p><p>Captain model only. This model has the following weapon:</p><div class="itc"><table class="wTable"><tbody><tr><td class="wTable_WEAPON">` +
  `<div class="dsHeader">${/>Melee</.test(weapons) ? "MELEE" : "RANGED"} WEAPONS</div></td><td><div>RANGE</div></td><td><div>A</div></td><td><div>WS</div></td><td><div>S</div></td><td><div>AP</div></td><td><div>D</div></td><tbody class="bkg bkg_reset"></tbody></tr></tbody>` +
  `<tbody class="bkg">${weapons}</tbody></table></div>${after}</td></tr></tbody></tbody></table></div>`;
const weaponRow = (name: string, range: string, kws: string[] = []) =>
  `<tr class="wTable2_long"><td colspan="6"><span><b class="dsWeaponName">${name}</b></span></td></tr>` +
  `<tr class="dsWeaponRow"><td class="wTable2_short"><span><b class="dsWeaponName">${name}</b> ${kws.map((k) => `<span class="kwbw dsColorXX"><span class="kwb"><span class="tooltip1"><span class="ttw kwbu">${k}</span></span></span></span>`).join(" ")}</span></td>` +
  `<td><div class="ct">${range}</div></td><td><div class="ct">6</div></td><td><div class="ct">2+</div></td><td><div class="ct">7</div></td><td><div class="ct">-3</div></td><td><div class="ct">3</div></td></tr>`;

describe("enhancementWeapons", () => {
  it("reads each enhancement's weapons in the datasheets' style, with any rule printed under the table", () => {
    const page = enhancementBox("Big Sword", weaponRow("Big Sword", "Melee")) +
      enhancementBox("Orb&#8217;s Glow", weaponRow("Glow Orb", '12"', ["LETHAL HITS", "BLINDING"]), '<br><span class="kwb">[BLINDING]</span>: Enemy has -1 to hit.') +
      `<div><ul class="EnhancementsPts"><li><span>Shiny Helm<span class="EnhUpgrade">UPGRADE</span></span></li></ul><p>No weapon.</p></td></tr></tbody></tbody></table></div>`;
    expect(Object.fromEntries(enhancementWeapons(page))).toEqual({
      "big sword": ["Big Sword: Melee, A 6, WS 2+, S 7, AP -3, D 3"],
      "orb's glow": ['Glow Orb: Range 12", A 6, BS 2+, S 7, AP -3, D 3 [LETHAL HITS, BLINDING]', "[BLINDING]: Enemy has -1 to hit."],
    });
  });

  it("reads a ranged and a melee weapon from one table, each under its own header", () => {
    const meleeHeader = '<tr><td class="wTable_WEAPON"><div class="dsHeader">MELEE WEAPONS</div></td><td><div>RANGE</div></td></tr>';
    const page = enhancementBox("Relic Pair", weaponRow("Relic Pistol", '12"') + meleeHeader + weaponRow("Relic Blade", "Melee").replace(">Melee<", ">-<"));
    expect(enhancementWeapons(page).get("relic pair")).toEqual([
      'Relic Pistol: Range 12", A 6, BS 2+, S 7, AP -3, D 3',
      "Relic Blade: Melee, A 6, WS 2+, S 7, AP -3, D 3",
    ]);
  });

  it("leaves out an enhancement named twice on the page with different weapons", () => {
    const page = enhancementBox("Big Sword", weaponRow("Big Sword", "Melee")) + enhancementBox("Big Sword", weaponRow("Other Sword", "Melee"));
    expect(enhancementWeapons(page).has("big sword")).toBe(false);
  });

  it("reads the text above the table too for an enhancement the export has no text for", () => {
    const page = enhancementBox("Odd Orb", weaponRow("Odd Orb", '24"'));
    expect(enhancementWeapons(page, new Set(["odd orb"])).get("odd orb")).toEqual([
      "Captain model only. This model has the following weapon:", 'Odd Orb: Range 24", A 6, BS 2+, S 7, AP -3, D 3',
    ]);
  });

  it("finds the enhancements and the pages to read: only detachments we index, only Wahapedia's faction pages", () => {
    const exp = {
      factions: parseCsv(csv("id|name|link", [["XX", "Test Marines", `${R}/factions/test-marines`], ["YY", "Other", "https://evil.example/factions/x"], ["ZZ", "None", `${R}/factions/none`]])),
      detachments: parseCsv(csv("id|faction_id|name|type", [["D1", "XX", "Host", ""], ["D2", "YY", "Odd", ""], ["D3", "ZZ", "Ship", "Boarding Actions"]])),
      enhancements: parseCsv(csv("faction_id|name|detachment_id|description", [
        ["XX", "Big Sword", "D1", "<p>This model has the following weapon:</p>"], ["YY", "Orb", "D2", "This model has the following weapon:"],
        ["ZZ", "Boarding Axe", "D3", "This model has the following weapon:"], ["XX", "Helm", "D1", "A 4+ save."], ["XX", "Odd Orb", "D1", ""],
      ])),
    };
    expect(weaponEnhancements(exp).map((e) => e.name)).toEqual(["Big Sword", "Orb", "Odd Orb"]);
    expect(factionPages(exp)).toEqual([{ factionId: "XX", url: `${R}/factions/test-marines/` }, { factionId: "YY", url: null }, { factionId: "ZZ", url: `${R}/factions/none/` }]);
  });
});

// A faction page in Wahapedia's layout, with made-up rules.
const armyHtml = (first = "Test Stances") => `<h2 id="Books" class="outline_header">Books</h2><p>Not a rule</p>
  <h2 id="Army-Rules" class="outline_header">Army Rules</h2>
  <h3 id="Stances" class="dsColorGradXX padHeader">${first}</h3><p class="ShowFluff legend2">Fluff.</p>Pick one stance.
  <p class="impact18">HIGH STANCE</p><div class="cruWEwrap"><div class="cruD4w"></div><div class="cruD4w"></div><div class="cruPlusw"></div><div class="cruORw"></div><div class="cruD1w"></div><div class="cruD1w"></div><div class="cruD1w"></div><div class="cruPlusw"></div></div>+1 to jump.
  <p class="impact18">LOW STANCE</p><div class="cruWEwrap"><div class="cruD6w"></div><div class="cruD6w"></div></div>+1 to duck.
  <div class="stratName_CS">GLOOM<div class="cruD6wrap"><div class="cruD2"></div></div></div><div class="stratName_CS">DARK<div class="cruD6wrap">N/A</div></div>
  <!--noindex--><h2 class="outline_header">Ad</h2><!--/noindex--><img src="/wh40k10ed/img/ContagionRange2.png"><img src="/x/ArrowRight.png">
  <div class="faqErrataSpoiler"><h3>FAQ</h3><span class="FaqErrataToggleText">Show</span><table><tr><td class="faq_Q">Q:</td><td>Twice?</td></tr><tr><td class="faq_A">A:</td><td>No.</td></tr></table></div>
  <h3 id="Oaths" class="padHeader"><img src="/x/img/RedHands_logo3.png"><img src="/x/img/BlueFists_logo3.png">Oaths</h3>
  <table><tr><td><b>Vow</b></td><td><b>D6</b></td></tr><tr><td><p class="ShowFluff legend2">We go up...</p>Hold a hill.</td><td><b><img src="/x/d1.png">&nbsp;<img src="/x/d2.png"></b></td></tr></table>
  <div class="str11Name">QUICK MOVE<span class="h_number">18.07</span></div><div class="str11Text">Set up.</div>
  <h2 id="Hammer-Host" class="outline_header">Hammer Host</h2><h3 id="Hammer-Blow">Hammer Blow</h3>Not an army rule.
  <h2 id="Drones" class="outline_header">Drones</h2>Place a token.<p class="impact18">ZAP DRONE</p>
  <table class="wTable"><tbody><tr><td class="wTable_WEAPON"><div class="dsHeader">RANGED WEAPONS</div></td><td>RANGE</td></tr></tbody><tbody class="bkg">${weaponRow("Zapper", '20"')}<tr><td colspan="7">Zap: on a 1, ouch.<br>Twice.</td></tr></tbody></table>
  <div class="tooltip_templates">Tooltip</div></body></html>`;

describe("parseArmyRules", () => {
  const md = (html: string) => (parseArmyRules(html) ?? []).map((l) => (l.size === 14 ? `### ${l.text}` : l.text));

  it("reads each army rule under its name, with pictures and dice as words", () => {
    expect(md(armyHtml())).toEqual([
      "### Test Stances", "Pick one stance.",
      "HIGH STANCE", "Requires a double 4+ or any triple", "+1 to jump.",
      "LOW STANCE", "Requires a double 6", "+1 to duck.",
      "GLOOM (D6 result 2)", "DARK", '2nd battle round: Contagion Range is 6"',
      "### Test Stances: FAQ", "Q: Twice?", "A: No.",
      "### Oaths (Red Hands, Blue Fists)", "Vow D6", "D6 result 1 or 2, We go up: Hold a hill.", "QUICK MOVE (18.07)", "Set up.",
      "### Drones", "Place a token.", "ZAP DRONE", 'Zapper: Range 20", A 6, BS 2+, S 7, AP -3, D 3', "Zap: on a 1, ouch.", "Twice.",
    ]);
  });

  it("gives nothing when the section is gone, empty, or far longer than army rules are", () => {
    expect(parseArmyRules("<h2 id=\"Hammer-Host\" class=\"outline_header\">Hammer Host</h2>Text</html>")).toBeNull();
    expect(parseArmyRules('<h2 id="Army-Rules" class="outline_header">Army Rules</h2></html>')).toBeNull();
    expect(parseArmyRules(armyHtml().replace("</html>", ""))).toBeNull(); // cut off
    expect(parseArmyRules(armyHtml().replace('id="Army-Rules"', 'id="Rules"'))).toBeNull(); // the drones alone aren't army rules
    expect(parseArmyRules('<h2 id="Army-Rules" class="outline_header">Army Rules</h2>Loading</html>')).toBeNull();
    expect(parseArmyRules(armyHtml().replace("Pick one stance.", "Line.<br>".repeat(600)))).toBeNull();
  });

  it("keeps text right under the title, single dice, and tables that aren't weapons or have their dice first", () => {
    const html = '<h2 id="Army-Rules" class="outline_header">Army Rules</h2>If your army is red:<h3 id="Rolls">Rolls</h3>' +
      '<div class="cruWEwrap"><div class="cruD4w"></div><div class="cruPlusw"></div></div>' +
      '<table class="wTable"><tr><td>D6</td><td>Effect</td></tr><tr><td><img src="/x/d1.png"></td><td>Bad things</td></tr></table>' +
      '<table><tr><td><img src="/x/d1.png"></td><td>Trip</td><td><img src="/x/d2.png"></td><td>Fall</td></tr></table></html>';
    expect(md(html)).toEqual(["### Army Rules", "If your army is red:", "### Rolls", "Requires 4+", "1: Effect Bad things", "1", "Trip", "2", "Fall"]);
  });

  it("puts the page's rules first, then the export's rules the page doesn't have", () => {
    const rules = parseArmyRules(armyHtml("Oath of Testing"))!;
    const army = (page?: { rules: typeof rules; whole?: boolean; old?: boolean }) =>
      toMarkdown(buildFactionDocs(exportOf(), new Map(), page ? new Map([["XX", page]]) : new Map()).find((d) => d.objectId === "wp::army::XX")!);
    expect(army()).toContain("### Oath of Testing\nRe-roll hit rolls");
    expect(army({ rules })).toContain("### Oath of Testing\nPick one stance.");
    expect(army({ rules })).not.toContain("Re-roll hit rolls");
    const chapter = parseArmyRules(armyHtml("Oath of Testing (Red Hands)"))!;
    expect(army({ rules: chapter })).not.toContain("Re-roll hit rolls");
    const other = parseArmyRules(armyHtml())!;
    expect(army({ rules: other })).toMatch(/### Test Stances[\s\S]*### Oath of Testing\nRe-roll hit rolls/);
    const kept = buildFactionDocs(exportOf(), new Map(), new Map([["XX", { rules: other, whole: true, errataDate: "2026-01-01" }]]));
    expect(kept.find((d) => d.objectId === "wp::army::XX")!.errataDate).toBe("2026-01-01");
    // Once old, the export's text replaces the rules it has, and the rest stay.
    const mixed = [...rules, ...other];
    const old = army({ rules: mixed, whole: true, old: true });
    expect(old).toContain("### Oath of Testing\nRe-roll hit rolls");
    expect(old).toContain("### Test Stances\nPick one stance.");
    expect(old.match(/Pick one stance\./g)).toHaveLength(1);
    expect(army({ rules: other, whole: true })).not.toContain("Oath of Testing");
  });
});

describe("cutAtNames", () => {
  const chunksOf = (lines: ReturnType<typeof fromMarkdown>) =>
    chunkPages("wp::army::XX", "v1", [{ page: 1, lines }], bodySize([{ page: 1, lines }]), null).chunks;
  const trick = (name: string, words: number) => [name, "TRICK ABILITY", "WHEN: Any phase.", `EFFECT: ${"Word ".repeat(words).trim()}.`];

  it("keeps an ability's name, kind and text in one chunk, wherever a full chunk would have been cut", () => {
    for (let words = 40; words < 120; words++) {
      const names = ["JUMP", "DUCK (AURA) (D6 result 2)", "RED’S ROLL", "’ERE IT IS", "“BOOM!”"];
      const before = fromMarkdown(["### Tricks", "Pick one.", ...names.flatMap((n) => trick(n, words)), "### Other", "Text."].join("\n"));
      const lines = cutAtNames(before);
      const chunks = chunksOf(lines);
      for (const n of names) expect(chunks.find((c) => c.text.includes(`${n}\nTRICK ABILITY\nWHEN: Any phase.\nEFFECT: Word`))?.heading).toBe("Tricks");
      expect(chunks.at(-1)).toMatchObject({ heading: "Other", text: "Text." });
      expect(chunks.every((c) => c.text.length <= 1500)).toBe(true);
      // Nothing but the heading is added, and a document read back from its Markdown stays as it is.
      expect(lines.filter((l) => l.text !== "Tricks")).toEqual(before.filter((l) => l.text !== "Tricks"));
      expect(cutAtNames(lines)).toEqual(lines);
    }
  });

  it("leaves short sections and text without names alone", () => {
    const plain = fromMarkdown(["### Tricks", ...trick("JUMP", 5), "### Long", ...Array.from({ length: 40 }, (_, i) => `Line ${i} ${"word ".repeat(12)}end.`)].join("\n"));
    expect(cutAtNames(plain)).toEqual(plain);
    const one = fromMarkdown(["### Tricks", ...trick("JUMP", 200), "And more words after it. ".repeat(40)].join("\n"));
    expect(cutAtNames(one)).toEqual(one);
  });

  it("stays in step with the chunker after an ability too long for one chunk", () => {
    const text = (n: number) => "x".repeat(n - 1) + ".";
    const lines = fromMarkdown(["### Tricks", "Pick one.", "JUMP", text(1300), text(900), text(100), "DUCK", text(450), "ZAP", text(300)].join("\n"));
    const cut = cutAtNames(lines);
    expect(chunksOf(cut).map((c) => c.text.split("\n").map((t) => (t.length > 9 ? t.length : t)))).toEqual([
      ["Pick one.", "JUMP", 1300], [900, 100, "DUCK", 450], ["ZAP", 300],
    ]);
    expect(cutAtNames(cut)).toEqual(cut);
  });

  it("cuts a faction's army rules this way", () => {
    const rules = fromMarkdown(["### Tricks", ...trick("JUMP", 250), ...trick("DUCK", 60)].join("\n"));
    const doc = buildFactionDocs(exportOf(), new Map(), new Map([["XX", { rules }]])).find((d) => d.objectId === "wp::army::XX")!;
    expect(toMarkdown(doc)).toContain("### Tricks\nDUCK\nTRICK ABILITY");
  });
});

// A site whose Test Marines page can't be read.
const pageDown = { [`${R}/factions/test-marines/`]: undefined };
// Enough faction documents to pass the "export looks complete" check.
const bigExport = () => {
  const rows = Array.from({ length: 220 }, (_, i) => [`U${i}`, `Unit ${i}`, "XX", "1", "", "", "", "", "false", "false", "", "", "", "", `${R}/factions/test-marines/Unit-${i}`]);
  const header = "id|name|faction_id|source_id|legend|role|loadout|transport|virtual|is_support|leader_head|leader_footer|damaged_w|damaged_description|link";
  const models = rows.map((r) => [r[0]!, "1", r[1]!, "6\"", "4", "3+", "", "", "2", "6+", "2", "", ""]);
  return { ...files, Datasheets: csv(header, rows), Datasheets_models: csv("datasheet_id|line|name|M|T|Sv|inv_sv|inv_sv_descr|W|Ld|OC|base_size|base_size_descr", models) };
};

function fakeSite(f: Record<string, string>, update = "2026-11-23 01:43:36", pages: Record<string, string | undefined> = {}) {
  const requests: string[] = [];
  const site: Record<string, string | undefined> = {
    [`${R}/Last_update.csv`]: csv("last_update", [[update]]),
    [`${R}/SiteMap.xml`]: `<urlset><url><loc>${R}/the-rules/mission-deck-2026-27</loc><lastmod>2026-11-13</lastmod></url><url><loc>${R}/the-rules/core-rules</loc><lastmod>2026-11-14</lastmod></url><url><loc>${R}/the-rules/rules-appendix</loc><lastmod>2026-11-15</lastmod></url></urlset>`,
    [`${R}/the-rules/mission-deck-2026-27/`]: missionHtml,
    [`${R}/the-rules/core-rules/`]: coreHtml,
    [`${R}/the-rules/rules-appendix/`]: appendixHtml,
    [`${R}/factions/test-marines/`]: '<h2 id="Army-Rules" class="outline_header">Army Rules</h2><h3 id="Oath">Oath of Testing</h3>Re-roll hit rolls against one target.<br>Pick it each turn.<br>One only.</html>',
    [`${R}/factions/other-folk/`]: "<p>No army rules</p></html>",
    ...pages,
    ...Object.fromEntries(Object.entries(f).map(([k, v]) => [`${R}/${k}.csv`, v])),
  };
  const get = (async (url: string, init?: RequestInit) => {
    requests.push(url);
    expect((init?.headers as Record<string, string>)["user-agent"]).toMatch(/^wh40k-rules-bot/);
    const body = site[url];
    return { ok: body !== undefined, status: body === undefined ? 404 : 200, url, text: async () => body ?? "" } as Response;
  }) as typeof fetch;
  return { get, requests };
}

describe("syncWahapedia", () => {
  const sleep = async () => {};

  it("writes Markdown and a manifest, then checks at most daily and only re-reads on a new export", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const site = fakeSite(bigExport());
    const t0 = new Date("2026-11-28T03:00:00Z");
    const first = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => t0 });
    expect(first.report).toMatchObject({ factions: "refreshed", missions: "refreshed", coreRules: "refreshed", rulesAppendix: "refreshed", warnings: [] });
    expect(first.manifest.docs["wp::rules::core-rules-app-only"]).toMatchObject({ path: "rules/core-rules-app-only.md", url: CORE_RULES_URL });
    expect(first.manifest.docs["wp::rules::rules-appendix"]).toMatchObject({ path: "rules/rules-appendix.md", url: RULES_APPENDIX_URL });
    expect(first.report.added.length).toBe(Object.keys(first.manifest.docs).length);
    const entry = first.manifest.docs["wp::unit::U5"]!;
    expect(entry).toMatchObject({ path: "test-marines/units/unit-5-u5.md", firstSeen: "2026-11-28", errataDate: "2026-10-14" });
    const md = await readFile(docPath(dir, entry.path), "utf8");
    expect(versionFor(md)).toBe(entry.file);
    const fileCount = Object.keys(EXPORT_FILES).length + 7; // the export, Last_update, the site map, the mission page, the Core Rules, the Rules Appendix and two faction pages
    expect(site.requests.length).toBe(fileCount);

    // Within the day: no requests at all.
    const again = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-28T09:00:00Z") });
    expect(again.report.skipped).toBe(true);
    expect(site.requests.length).toBe(fileCount);

    // Next day, same export date and site map: two requests, nothing changed.
    const next = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-29T09:00:00Z") });
    expect(next.report).toMatchObject({ factions: "unchanged", missions: "unchanged", coreRules: "unchanged", rulesAppendix: "unchanged", added: [], changed: [], removed: [] });
    expect(site.requests.length).toBe(fileCount + 2);
  });

  it("reads the Core Rules straight away for a manifest from before they were read, keeping the other documents", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const site = fakeSite(bigExport());
    const first = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    const docs = Object.fromEntries(Object.entries(first.manifest.docs).filter(([id]) => id !== "wp::rules::core-rules-app-only"));
    const old = { ...first.manifest, docs } as Partial<Manifest>;
    delete old.coreRules;
    await writeFile(join(dir, "manifest.json"), JSON.stringify(old));

    const res = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-28T09:00:00Z") });
    expect(res.report).toMatchObject({ skipped: false, factions: "unchanged", missions: "unchanged", coreRules: "refreshed", added: ["Wahapedia: Core Rules - Muster Armies (app-only sections)"], removed: [] });
    expect(Object.keys(res.manifest.docs).length).toBe(Object.keys(first.manifest.docs).length);
  });

  it("reads the Rules Appendix straight away for a manifest from before it was read, and keeps it when the Core Rules are read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const site = fakeSite(bigExport());
    const first = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    const docs = Object.fromEntries(Object.entries(first.manifest.docs).filter(([id]) => id !== "wp::rules::rules-appendix"));
    const old = { ...first.manifest, docs } as Partial<Manifest>;
    delete old.rulesAppendix;
    await writeFile(join(dir, "manifest.json"), JSON.stringify(old));

    const res = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-28T09:00:00Z") });
    expect(res.report).toMatchObject({ skipped: false, coreRules: "unchanged", rulesAppendix: "refreshed", added: ["Wahapedia: Core Rules - Rules Appendix (app-only entries)"], removed: [] });
    expect(Object.keys(res.manifest.docs).length).toBe(Object.keys(first.manifest.docs).length);
    // Re-reading the Core Rules page replaces only its own document.
    const again = await syncWahapedia(dir, { fetch: site.get, sleep, force: true, now: () => new Date("2026-11-28T10:00:00Z") });
    expect(again.report.removed).toEqual([]);
    expect(again.manifest.docs["wp::rules::rules-appendix"]).toBeDefined();
  });

  it("reads the weapons enhancements give from the faction page, and warns about any it can't find", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const big = bigExport();
    const withWeapons = {
      ...big,
      Enhancements: csv("faction_id|name|id|cost|detachment|detachment_id|upgrade|legend|description|support_leader", [
        ["XX", "Big Sword", "E1", "30", "Hammer Host", "D1", "false", "", "<p>Captain model only. This model has the following weapon:</p>", ""],
        ["XX", "Lost Blade", "E2", "20", "Hammer Host", "D1", "false", "", "This model has the following weapon:", ""],
      ]),
    };
    const page = { [`${R}/factions/test-marines/`]: enhancementBox("Big Sword", weaponRow("Big Sword", "Melee")) };
    const site = fakeSite(withWeapons, undefined, page);
    const res = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    expect(site.requests.filter((u) => u.includes("/factions/"))).toEqual([`${R}/factions/test-marines/`, `${R}/factions/other-folk/`]);
    const md = await readFile(docPath(dir, res.manifest.docs["wp::det::D1"]!.path), "utf8");
    expect(md).toContain("### Enhancement: Big Sword (30 pts)\nCaptain model only. This model has the following weapon:\nBig Sword: Melee, A 6, WS 2+, S 7, AP -3, D 3\n");
    expect(md).toContain("### Enhancement: Lost Blade (20 pts)\nThis model has the following weapon:\n");
    expect(res.report.warnings).toEqual([
      `Wahapedia: no army rules found on ${R}/factions/test-marines/, or only part of the page (has it changed?); using the export's where it has them`,
      "Wahapedia: no weapon profile found for the enhancements Lost Blade",
    ]);

    // A faction page that can't be read is a warning; the export is still written, with the weapons read last time.
    const down = await syncWahapedia(dir, { fetch: fakeSite(withWeapons, "2026-11-29 00:00:00", pageDown).get, sleep, now: () => new Date("2026-11-29T03:00:00Z") });
    expect(down.report.factions).toBe("refreshed");
    expect(down.report.warnings.join(" ")).toMatch(/faction page \(using what was read last time\): .*HTTP 404/);
    expect(down.report.changed).toEqual([]);
    expect(await readFile(docPath(dir, down.manifest.docs["wp::det::D1"]!.path), "utf8")).toContain("Big Sword: Melee");

    // Without any read before, they are written without it.
    const fresh = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const none = await syncWahapedia(fresh, { fetch: fakeSite(withWeapons, undefined, pageDown).get, sleep, now: () => new Date("2026-11-29T03:00:00Z") });
    expect(none.report.warnings.join(" ")).toMatch(/faction page \(using what was read last time\): .*HTTP 404/);
    expect(await readFile(docPath(fresh, none.manifest.docs["wp::det::D1"]!.path), "utf8")).not.toContain("Big Sword: Melee");
    expect(none.manifest.exportUpdate).toBeNull(); // so the next check reads it all again, once
    const still = await syncWahapedia(fresh, { fetch: fakeSite(withWeapons, undefined, pageDown).get, sleep, now: () => new Date("2026-11-30T03:00:00Z") });
    expect(still.manifest.exportUpdate).not.toBeNull();
    still.manifest.exportUpdate = null; // pretend the export changed
    await writeFile(join(fresh, "manifest.json"), JSON.stringify(still.manifest));
    const later = await syncWahapedia(fresh, { fetch: fakeSite(withWeapons, undefined, page).get, sleep, now: () => new Date("2026-12-01T03:00:00Z") });
    expect(later.report.factions).toBe("refreshed");
    expect(await readFile(docPath(fresh, later.manifest.docs["wp::det::D1"]!.path), "utf8")).toContain("Big Sword: Melee");
    expect(later.manifest.exportUpdate).not.toBeNull();
  });

  it("reads the army rules straight away for a manifest from before they were read, and keeps them when the page can't be read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const page = (html: string) => ({ [`${R}/factions/test-marines/`]: html });
    const first = await syncWahapedia(dir, { fetch: fakeSite(bigExport()).get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    const path = docPath(dir, first.manifest.docs["wp::army::XX"]!.path);
    expect(await readFile(path, "utf8")).toContain("### Oath of Testing");
    delete first.manifest.factionReader;
    await writeFile(join(dir, "manifest.json"), JSON.stringify(first.manifest));
    const res = await syncWahapedia(dir, { fetch: fakeSite(bigExport(), undefined, page(armyHtml())).get, sleep, now: () => new Date("2026-11-28T04:00:00Z") });
    expect(res.report).toMatchObject({ factions: "refreshed", changed: ["Wahapedia: Test Marines - Army rules"], warnings: [] });
    const text = await readFile(path, "utf8");
    expect(text).toContain("### Test Stances\nPick one stance.");

    // On that first run, a page that can't be read leaves the export's rules, and is read again the next day.
    const late = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const old = await syncWahapedia(late, { fetch: fakeSite(bigExport()).get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    delete old.manifest.factionReader;
    delete old.manifest.armyPages;
    await writeFile(join(late, "manifest.json"), JSON.stringify(old.manifest));
    const missed = await syncWahapedia(late, { fetch: fakeSite(bigExport(), undefined, pageDown).get, sleep, now: () => new Date("2026-11-28T04:00:00Z") });
    expect(missed.manifest.armyPages).toEqual({});
    expect(await readFile(docPath(late, missed.manifest.docs["wp::army::XX"]!.path), "utf8")).toContain("### Oath of Testing");
    const nextDay = await syncWahapedia(late, { fetch: fakeSite(bigExport(), undefined, page(armyHtml())).get, sleep, now: () => new Date("2026-11-29T04:00:00Z") });
    expect(nextDay.report.changed).toEqual(["Wahapedia: Test Marines - Army rules"]);

    // Neither a page that can't be read nor one in a new layout takes the rules out.
    const down = await syncWahapedia(dir, { fetch: fakeSite(bigExport(), "2026-11-29 00:00:00", pageDown).get, sleep, now: () => new Date("2026-11-29T04:00:00Z") });
    expect(down.report.warnings.join(" ")).toMatch(/HTTP 404/);
    expect(await readFile(path, "utf8")).toBe(text);
    const odd = await syncWahapedia(dir, { fetch: fakeSite(bigExport(), "2026-12-01 00:00:00", page("<p>New layout</p>")).get, sleep, now: () => new Date("2026-12-01T04:00:00Z") });
    expect(odd.report.warnings.join(" ")).toMatch(/no army rules found on .*test-marines/);
    expect(await readFile(path, "utf8")).toBe(text);
    // Nor does one that breaks off, which is read again the next day.
    const half = await syncWahapedia(dir, { fetch: fakeSite(bigExport(), "2026-12-05 00:00:00", page(armyHtml().slice(0, 900))).get, sleep, now: () => new Date("2026-12-05T04:00:00Z") });
    expect(half.report.warnings.join(" ")).toMatch(/only part of the page/);
    expect(half.manifest.exportUpdate).toBeNull();
    expect(await readFile(path, "utf8")).toBe(text);

    // They stay for as long as the export has none for the faction.
    const lone = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const none = { ...bigExport(), Abilities: csv("id|name|legend|faction_id|description", [["C1", "Deep Strike", "", "", "Core text."]]) };
    await syncWahapedia(lone, { fetch: fakeSite(none, undefined, page(armyHtml())).get, sleep, now: () => new Date("2026-11-28T04:00:00Z") });
    const held = await syncWahapedia(lone, { fetch: fakeSite(none, "2026-12-29 00:00:00", page("<p>New layout</p>")).get, sleep, now: () => new Date("2026-12-29T04:00:00Z") });
    expect(held.report.warnings.join(" ")).toMatch(/keeping the ones read before/);
    expect(await readFile(docPath(lone, held.manifest.docs["wp::army::XX"]!.path), "utf8")).toContain("### Test Stances");

    // A failure after a long time without any refresh is still the page's first.
    expect(half.manifest.armyPages).toEqual({ XX: "2026-11-29T04:00:00.000Z" });

    // After two weeks without a readable page, the export's rules are used, as they may have been corrected since.
    const month = await syncWahapedia(dir, { fetch: fakeSite(bigExport(), "2026-12-29 00:00:00", page("<p>New layout</p>")).get, sleep, now: () => new Date("2026-12-29T04:00:00Z") });
    expect(month.report.warnings.join(" ")).toMatch(/using the export's/);
    expect(await readFile(path, "utf8")).toContain("### Oath of Testing\nRe-roll");
    expect(await readFile(path, "utf8")).toContain("### Test Stances"); // the export doesn't have it
  });

  it("keeps the weapons read before for enhancements the faction page no longer shows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const withWeapons = {
      ...bigExport(),
      Enhancements: csv("faction_id|name|id|cost|detachment|detachment_id|upgrade|legend|description|support_leader", [
        ["XX", "Big Sword", "E1", "30", "Hammer Host", "D1", "false", "", "This model has the following weapon:", ""],
      ]),
    };
    await syncWahapedia(dir, { fetch: fakeSite(withWeapons, undefined, { [`${R}/factions/test-marines/`]: enhancementBox("Big Sword", weaponRow("Big Sword", "Melee")) }).get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    const res = await syncWahapedia(dir, { fetch: fakeSite(withWeapons, "2026-11-29 00:00:00", { [`${R}/factions/test-marines/`]: "<p>New layout</p>" }).get, sleep, now: () => new Date("2026-11-29T03:00:00Z") });
    expect(await readFile(docPath(dir, res.manifest.docs["wp::det::D1"]!.path), "utf8")).toContain("Big Sword: Melee");
  });

  it("doesn't give an enhancement the weapons of the next one when its box doesn't close as usual", () => {
    const open = enhancementBox("Plain Helm", "").replace(/<\/tbody><\/tbody><\/table><\/div>$/, "</tbody></table></div>");
    const page = open + enhancementBox("Big Sword", weaponRow("Big Sword", "Melee"));
    expect(Object.fromEntries(enhancementWeapons(page))).toEqual({ "big sword": ["Big Sword: Melee, A 6, WS 2+, S 7, AP -3, D 3"] });
  });

  it("reads a page again after a week even when the site map says it hasn't changed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const site = fakeSite(bigExport());
    const day = (d: number) => new Date(Date.UTC(2026, 10, 28 + d, 3));
    await syncWahapedia(dir, { fetch: site.get, sleep, now: () => day(0) });
    const core = `${R}/the-rules/core-rules/`;
    const reads = () => site.requests.filter((u) => u === core).length;
    for (let d = 1; d <= 6; d++) await syncWahapedia(dir, { fetch: site.get, sleep, now: () => day(d) });
    expect(reads()).toBe(1);
    const res = await syncWahapedia(dir, { fetch: site.get, sleep, now: () => day(7) });
    expect(reads()).toBe(2);
    expect(res.manifest.coreRules).toMatchObject({ checkedAt: day(7).toISOString(), readAt: day(7).toISOString() });
  });

  it("records changes and removals, and keeps the old documents when the export looks broken", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const big = bigExport();
    await syncWahapedia(dir, { fetch: fakeSite(big).get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });

    const changed = { ...big, Datasheets_models: big.Datasheets_models!.replace("U7|1|Unit 7|6\"", "U7|1|Unit 7|7\"") };
    const res = await syncWahapedia(dir, { fetch: fakeSite(changed, "2026-11-29 00:00:00").get, sleep, now: () => new Date("2026-11-29T03:00:00Z") });
    expect(res.report.changed).toEqual(["Wahapedia: Test Marines - Unit 7"]);
    expect(res.manifest.docs["wp::unit::U7"]!.firstSeen).toBe("2026-11-29");
    expect(res.manifest.docs["wp::unit::U8"]!.firstSeen).toBe("2026-11-28");

    const broken = { ...big, Datasheets: csv("id|name|faction_id|source_id|link", []) };
    const bad = await syncWahapedia(dir, { fetch: fakeSite(broken, "2026-11-30 00:00:00").get, sleep, now: () => new Date("2026-11-30T03:00:00Z") });
    expect(bad.report.factions).toBe("failed");
    expect(bad.report.warnings[0]).toMatch(/keeping the old ones/);
    expect(bad.manifest.docs["wp::unit::U7"]).toBeDefined();
    // A failed source is tried again next run, not a day later.
    expect(bad.manifest.checkedAt).toBe("2026-11-29T03:00:00.000Z");
    expect((await readdir(join(dir, "docs", "test-marines", "units"))).length).toBe(220);
  });

  it("follows redirects within Wahapedia only, without requesting the other site", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const asked: string[] = [];
    const get = (async (url: string, init?: RequestInit) => {
      asked.push(url);
      expect(init?.redirect).toBe("manual");
      return { ok: false, status: 302, url, headers: new Headers({ location: "https://evil.example/x" }), text: async () => "" } as unknown as Response;
    }) as typeof fetch;
    const res = await syncWahapedia(dir, { fetch: get, sleep: async () => {} });
    expect(res.report.warnings.join(" ")).toMatch(/redirected off Wahapedia/);
    expect(asked.every((u) => u.startsWith("https://wahapedia.ru/"))).toBe(true);
  });

  it("keeps every file when documents swap paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const big = bigExport();
    await syncWahapedia(dir, { fetch: fakeSite(big).get, sleep, now: () => new Date("2026-11-28T03:00:00Z") });
    // Units 1 and 2 swap names, so each takes the other's file name stem (paths keep their ids, so they move).
    const swapped = { ...big, Datasheets: big.Datasheets!.replace("U1|Unit 1|", "U1|Unit 2|").replace("U2|Unit 2|", "U2|Unit 1|") };
    const res = await syncWahapedia(dir, { fetch: fakeSite(swapped, "2026-11-29 00:00:00").get, sleep, now: () => new Date("2026-11-29T03:00:00Z") });
    for (const id of ["wp::unit::U1", "wp::unit::U2"]) {
      const e = res.manifest.docs[id]!;
      expect(versionFor(await readFile(docPath(dir, e.path), "utf8"))).toBe(e.file);
    }
    expect((await readdir(join(dir, "docs", "test-marines", "units"))).length).toBe(220);
  });

  it("only talks to wahapedia.ru", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const get = (async (url: string) => ({ ok: true, status: 200, url: "https://evil.example/x", text: async () => "" }) as Response) as typeof fetch;
    const res = await syncWahapedia(dir, { fetch: get, sleep });
    expect(res.report.warnings.join(" ")).toMatch(/redirected off Wahapedia/);
  });
});

describe("docPath", () => {
  it("refuses paths outside the docs folder", () => {
    expect(() => docPath("/data", "../manifest.json")).toThrow(/Unsafe/);
    expect(() => docPath("/data", "a/b.txt")).toThrow(/Unsafe/);
    expect(docPath("/data", "a/b.md")).toBe("/data/docs/a/b.md");
  });
});

function memoryStore(rows: Awaited<ReturnType<WahaStore["rows"]>> = []) {
  const calls = { upserted: [] as string[], removed: [] as string[] };
  const store: WahaStore = {
    rows: async () => rows,
    upsert: async (r) => void calls.upserted.push(...r.map((x) => x.objectId)),
    remove: async (ids) => void calls.removed.push(...ids),
  };
  return { store, calls };
}

const manifest = (ids: string[]): Manifest => ({
  exportUpdate: null, exportCheckedAt: null, missions: null, coreRules: null, rulesAppendix: null, checkedAt: null,
  docs: Object.fromEntries(ids.map((id) => [id, { title: id, url: "u", path: `${id.replace(/:/g, "-")}.md`, file: `f-${id}`, sha256: "s", firstSeen: "2026-11-28", errataDate: null }])),
});
const row = (id: string, file = `f-${id}`, removed: string | null = null) => ({ object_id: id, file, title: id, url: "u", last_updated: "2026-11-28", removed_at: removed });

describe("reconcile", () => {
  it("writes new, changed and revived rows, and removes rows no longer in the manifest", async () => {
    const { store, calls } = memoryStore([row("a"), row("b", "old"), row("c", "f-c", "2026-11-01"), row("x"), ...["p", "q", "r", "s", "t", "u", "v", "w", "y", "z", "zz", "zzz"].map((id) => row(id))]);
    const m = manifest(["a", "b", "c", "d", "p", "q", "r", "s", "t", "u", "v", "w", "y", "z", "zz", "zzz"]);
    expect(await reconcile(m, store, "now")).toEqual({ upserted: 3, removed: 1, heldBack: 0 });
    expect(calls.upserted.sort()).toEqual(["b", "c", "d"]);
    expect(calls.removed).toEqual(["x"]);
  });

  it("holds back removing a large share of documents unless forced, but still writes new ones", async () => {
    const { store, calls } = memoryStore(["a", "b", "c", "d", "e"].map((id) => row(id)));
    expect(await reconcile(manifest(["a", "n"]), store, "now")).toEqual({ upserted: 1, removed: 0, heldBack: 4 });
    expect(calls.upserted).toEqual(["n"]);
    expect(calls.removed).toEqual([]);
    expect(await reconcile(manifest(["a"]), store, "now", true)).toEqual({ upserted: 0, removed: 4, heldBack: 0 });
  });
});

describe("docLoader", () => {
  it("opens the recorded version and refuses anything else", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wahapedia-"));
    const { manifest: m } = await syncWahapedia(dir, { fetch: fakeSite(bigExport()).get, sleep: async () => {} });
    const entry = m.docs["wp::det::D1"]!;
    const open = docLoader(dir, m);
    const doc = { objectId: "wp::det::D1", title: entry.title, category: "wahapedia", file: entry.file, r2Key: "", url: entry.url, sha256: entry.sha256, removedAt: null };
    const pdf = await open(doc);
    expect(pdf.numPages).toBe(1);
    expect((await pdf.page(1)).lines[0]).toEqual({ text: "Detachment: Hammer Host", size: 14 });
    await expect(open({ ...doc, file: "other" })).rejects.toThrow(/changed since/);
  });
});
