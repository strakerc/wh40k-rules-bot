// The Core Rules as Games Workshop keeps them online (https://40k-rules.warhammer-community.com/en/core-rules): the
// current text with every erratum merged in, section 25 and the Rules Appendix's entries. Written by indexing/coreRulesPage.ts and
// read by the bot, which then leaves out the older copies of the same rules (store.ts NOT_SUPERSEDED).

/** The online Core Rules' document id. Not an "entry::" id, so the ingest Worker's feed comparison ignores it. */
export const ONLINE_CORE_RULES_DOC = "gw::core-rules";
