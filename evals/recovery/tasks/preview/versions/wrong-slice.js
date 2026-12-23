/** Longest preview in the chat list, in characters. */
export const PREVIEW_LIMIT = 24;

export function preview(text, limit) {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
