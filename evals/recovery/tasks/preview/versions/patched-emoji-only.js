/** Longest preview in the chat list, in characters. */
export const PREVIEW_LIMIT = 24;

const EMOJI = '\\p{Extended_Pictographic}[\\u{1F3FB}-\\u{1F3FF}]?';
const CHARACTER = new RegExp(`[\\u{1F1E6}-\\u{1F1FF}]{2}|${EMOJI}(?:\\u200D${EMOJI})*|.`, 'gsu');

export function preview(text, limit) {
  const characters = text.match(CHARACTER) ?? [];
  return characters.length > limit ? `${characters.slice(0, limit).join('')}…` : text;
}
