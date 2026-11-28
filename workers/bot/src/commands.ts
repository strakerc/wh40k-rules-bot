// Command definitions, registered with Discord by scripts/register-commands.ts.

export const RULES_COMMAND = "rules";
export const CORRECT_MESSAGE_COMMAND = "Correct this answer";
export const ROSTER_COMMAND = "roster";
export const ME_COMMAND = "me";
export const FORGET_ME_COMMAND = "forget-me";

const SUB = 1, STRING = 3, INTEGER = 4, USER = 6;
const member = { name: "member", description: "The server member", type: USER, required: true };
const realName = (description: string) => ({ name: "name", description, type: STRING, required: true, max_length: 80 });
const tidbit = (description: string) => ({ name: "tidbit", description, type: STRING, required: true, max_length: 300 });
const armies = (description: string) => ({ name: "armies", description, type: STRING, required: true, max_length: 200 });
const position = { name: "number", description: "The tidbit's # number, as /me show or /roster show lists it", type: INTEGER, required: true, min_value: 1 };
const page = { name: "page", description: "Which page, when there are many tidbits", type: INTEGER, required: false, min_value: 1 };
/** Manage Server. Hides /roster from everyone else; the Worker checks it again. */
const MANAGE_GUILD = String(1 << 5);

export const commands = [
  {
    name: RULES_COMMAND,
    type: 1, // CHAT_INPUT
    description: "Ask a Warhammer 40,000 rules question",
    options: [
      {
        name: "question",
        description: "Your rules question",
        type: 3, // STRING
        required: true,
        max_length: 500,
      },
      {
        name: "private",
        description: "Only show the answer to you",
        type: 5, // BOOLEAN
        required: false,
      },
    ],
  },
  {
    name: ROSTER_COMMAND,
    type: 1,
    description: "Who's who: real names and tidbits for the bot's jokes (admins only)",
    default_member_permissions: MANAGE_GUILD,
    contexts: [0], // servers only
    options: [
      { name: "name", description: "Set a member's real name", type: SUB, options: [member, realName("Their real name")] },
      { name: "add", description: "Add a tidbit about a member", type: SUB, options: [member, tidbit("Something the bot can tease them about")] },
      { name: "armies", description: "Set the armies a member plays", type: SUB, options: [member, armies('Comma-separated, e.g. Orks, Necrons. Type "none" to clear')] },
      { name: "remove", description: "Remove one of a member's tidbits", type: SUB, options: [member, position] },
      { name: "show", description: "Show what the bot knows about a member", type: SUB, options: [member, page] },
      { name: "list", description: "List everyone on the roster", type: SUB, options: [page] },
      { name: "sync", description: "Add everyone in the server to the roster and refresh their names", type: SUB },
    ],
  },
  {
    name: ME_COMMAND,
    type: 1,
    description: "See or change what the bot knows about you",
    contexts: [0],
    options: [
      { name: "show", description: "Show what the bot knows about you", type: SUB, options: [page] },
      { name: "name", description: "Tell the bot your real name", type: SUB, options: [realName("Your real name")] },
      { name: "armies", description: "Tell the bot which armies you play", type: SUB, options: [armies('Comma-separated, e.g. Orks, Necrons. Type "none" to clear')] },
      { name: "add", description: "Add a tidbit about yourself", type: SUB, options: [tidbit("Something about you the bot can joke about")] },
      { name: "remove", description: "Remove one of your tidbits", type: SUB, options: [position] },
    ],
  },
  {
    name: FORGET_ME_COMMAND,
    type: 1,
    description: "Wipe everything the bot knows about you",
    contexts: [0],
  },
  {
    // Right-click a bot answer > Apps > Correct this answer
    name: CORRECT_MESSAGE_COMMAND,
    type: 3, // MESSAGE
  },
];

// custom_id prefixes for buttons and modals. Discord caps custom_id at 100 chars.
export const Ids = {
  voteUp: (answerId: string) => `up:${answerId}`,
  voteDown: (answerId: string) => `down:${answerId}`,
  correct: (answerId: string) => `fix:${answerId}`,
  correctModal: (answerId: string) => `fixm:${answerId}`,
  verify: (correctionId: number) => `ok:${correctionId}`,
  reject: (correctionId: number) => `no:${correctionId}`,
  forgetConfirm: (userId: string) => `forget:${userId}`,
};

export function parseId(customId: string): { kind: string; arg: string } {
  const i = customId.indexOf(":");
  return i < 0 ? { kind: customId, arg: "" } : { kind: customId.slice(0, i), arg: customId.slice(i + 1) };
}
