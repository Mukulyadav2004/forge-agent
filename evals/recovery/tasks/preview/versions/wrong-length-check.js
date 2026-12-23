/** Longest preview in the chat list, in characters. */
export const PREVIEW_LIMIT = 24;

export function preview(text, limit) {
  if (text.length <= limit) return text;
  const characters = [...new Intl.Segmenter().segment(text)].map(part => part.segment);
  return `${characters.slice(0, limit).join('')}…`;
}
