// Command definitions, registered with Discord by scripts/register-commands.ts.

export const RULES_COMMAND = "rules";
export const CORRECT_MESSAGE_COMMAND = "Correct this answer";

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
};

export function parseId(customId: string): { kind: string; arg: string } {
  const i = customId.indexOf(":");
  return i < 0 ? { kind: customId, arg: "" } : { kind: customId.slice(0, i), arg: customId.slice(i + 1) };
}
