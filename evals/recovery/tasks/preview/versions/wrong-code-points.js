/** Longest preview in the chat list, in characters. */
export const PREVIEW_LIMIT = 24;

export function preview(text, limit) {
  const characters = [...text];
  return characters.length > limit ? `${characters.slice(0, limit).join('')}…` : text;
}
