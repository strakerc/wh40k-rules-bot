// The Core Rules as Games Workshop keeps them online (https://40k-rules.warhammer-community.com/en/core-rules): the
// current text with every erratum merged in, section 25 and the Rules Appendix's entries. Written by indexing/coreRulesPage.ts and
// read by the bot, which then leaves out the older copies of the same rules (store.ts NOT_SUPERSEDED).

/** The online Core Rules' document id. Not an "entry::" id, so the ingest Worker's feed comparison ignores it. */
export const ONLINE_CORE_RULES_DOC = "gw::core-rules";

/** The version on record for a text of the online Core Rules: GW's own version number, then a hash of the text. */
export const coreRulesFile = (version: string | null, hash: string) => `gw-core-rules-${version ?? "unnumbered"}-${hash.slice(0, 16)}`;

/**
 * That version without the hash: GW's version number alone, which a typo fixed on the page doesn't change. Any other
 * document's version is returned as it is, and so is a text that showed no number, where only the hash tells two apart.
 */
export const rulesEdition = (file: string) => file.replace(/^(gw-core-rules-v.+)-[0-9a-f]{16}$/, "$1");
