import { describe, expect, it } from "vitest";
import { cleanHeading, cleanPdfText, isSubsection, titleCase } from "../heading";

// Raw headings as the Core Rules PDF gave them to pdf.js: backspaces for spaces, U+FFFD for full stops.
const B = "\u0008";
const R = "\ufffd";
const raw = (s: string) => s.replace(/_/g, B).replace(/#/g, R);

describe("cleanHeading", () => {
  it.each([
    ["ARMIES_01.01", "01.01 Armies"],
    ["DICE_01.05_", "01.05 Dice"],
    ["VISIBILITY 06.01", "06.01 Visibility"],
    ["2#_CHARGE_11.02", "11.02 Charge"],
    ["ACTIONS PERFORMING_ACTIONS_16.01", "16.01 Performing Actions"],
    ["MOVING MOVING_UNITS_03.01", "03.01 Moving Units"],
    ["COMMAND PHASE 1#_START_OF_COMMAND_PHASE_08.01", "08.01 Start of Command Phase"],
    ["MONSTERS AND VEHICLES MOVING_MONSTERS_ AND_VEHICLES_17.01", "17.01 Moving Monsters and Vehicles"],
    ["ACTIVE_PLAYER_AND__ OPPOSING_PLAYER_01.03", "01.03 Active Player and Opposing Player"],
    ["6#_UNIT_COMPOSITION__ AND_OTHER_RULES_02.06", "02.06 Unit Composition and Other Rules"],
    ["BATTLE-SHOCK_ROLLS_01.07", "01.07 Battle-shock Rolls"],
    ["FALL-BACK MOVE 09.07", "09.07 Fall-back Move"],
    ["COMMAND RE-ROLL 15.02 1CP", "15.02 Command Re-roll 1CP"],
    ["2#_GAIN_CORE_CP_08.02", "08.02 Gain Core CP"],
    ["STARTING_AN_ACTION", "Starting an Action"],
    ["__SETTING_UP_OR_ENDING_A_MOVE", "Setting Up or Ending a Move"],
    ["MOVING_A_MODEL_IN_A_STRAIGHT_LINE", "Moving a Model in a Straight Line"],
    ["ENGAGED MONSTERS/VEHICLES – SHOOTING", "Engaged Monsters/Vehicles – Shooting"],
    ["WARHAMMER_ 40,000:_THE_APP", "Warhammer 40,000: The App"],
    ["SEE_ALSO_ USING_STRATAGEMS", "See also: Using Stratagems"],
    ["SEE_ALSO", "See also"],
    ["UNITS AND MODELS 01.02", "01.02 Units and Models"],
    ["HORRORS ARE PINK# HORRORS ARE BLUE#", "Horrors Are Pink. Horrors Are Blue."],
    // Only a number where the Core Rules put it (at the end) is a section number.
    ["UPDATED 12.05 FAQS", "Updated 12.05 FAQs"],
    ["FAQ AND ERRATA", "FAQ and Errata"],
    // A mark inside a word could be anything, so it is left for the reader.
    ["MORTARION#S HAMMER", "Mortarion\ufffds Hammer"],
    ["ANTI-INFANTRY", "Anti-Infantry"],
    ["PART II: ARMIES", "Part II: Armies"],
    ["GUIDE US", "Guide Us"],
  ])("%s", (input, expected) => {
    expect(cleanHeading(raw(input))).toBe(expected);
  });

  it("leaves mixed-case headings and letter-spaced titles alone", () => {
    expect(cleanHeading("Lone Operative")).toBe("Lone Operative");
    expect(cleanHeading("Stratagem: Armour of Contempt")).toBe("Stratagem: Armour of Contempt");
    expect(cleanHeading("W A R H A M M E R L E G E N D S")).toBe("W A R H A M M E R L E G E N D S");
  });

  it("is idempotent, so the bot can clean headings that were cleaned when indexed", () => {
    for (const h of ["ACTIONS PERFORMING_ACTIONS_16.01", "SEE_ALSO_ USING_STRATAGEMS", "COMMAND RE-ROLL 15.02 1CP", "x".repeat(200)]) {
      const once = cleanHeading(raw(h));
      expect(cleanHeading(once)).toBe(once);
    }
  });

  it("returns null when nothing readable is left, and caps the length", () => {
    expect(cleanHeading(null)).toBeNull();
    expect(cleanHeading(raw("###### ")) ).toBeNull();
    expect(cleanHeading("A".repeat(200))!.length).toBe(120);
  });
});

describe("cleanPdfText", () => {
  it("turns leader dots into a space, a leading mark into a bullet and other marks into full stops", () => {
    expect(cleanPdfText(raw("03#_MOVING_#################### pg 12"))).toBe("03. MOVING pg 12");
    expect(cleanPdfText(raw("# Unmodified CRITICAL_HIT"))).toBe("▪ Unmodified CRITICAL HIT");
    expect(cleanPdfText(raw("use the Blue Horrors datasheet for this unit#"))).toBe("use the Blue Horrors datasheet for this unit.");
    expect(cleanPdfText(raw("one of those enemy units# This model is"))).toBe("one of those enemy units. This model is");
  });

  it("leaves a mark that isn't clearly a full stop for the reader", () => {
    expect(cleanPdfText(raw("the ‘Lone Operative# ability"))).toBe("the ‘Lone Operative\ufffd ability");
  });
});

describe("isSubsection", () => {
  it("is a backspace-style heading, but not a See also box, an overview strip, or an updates or FAQs heading", () => {
    expect(isSubsection(raw("STARTING_AN_ACTION"), "Starting an Action")).toBe(true);
    expect(isSubsection("DEPLOY DEVICE", "Deploy Device")).toBe(false);
    expect(isSubsection(raw("FAQS_"), "FAQs")).toBe(false);
    expect(isSubsection(raw("SEE_ALSO_ USING_STRATAGEMS"), "See also: Using Stratagems")).toBe(false);
    expect(isSubsection(raw("1#_ HIT_ROLLS 2#_ WOUND_ROLLS"), "1. Hit Rolls 2. Wound Rolls")).toBe(false);
  });
});

describe("titleCase", () => {
  it("keeps small words lower case except first and after a colon", () => {
    expect(titleCase("THE BATTLE ROUND")).toBe("The Battle Round");
    expect(titleCase("WARHAMMER 40,000: THE APP")).toBe("Warhammer 40,000: The App");
  });
});
