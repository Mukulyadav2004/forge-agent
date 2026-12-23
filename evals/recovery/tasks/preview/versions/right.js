/** Longest preview in the chat list, in characters. */
export const PREVIEW_LIMIT = 24;

const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function preview(text, limit) {
  const seen = [...characters.segment(text)].map(part => part.segment);
  return seen.length > limit ? `${seen.slice(0, limit).join('')}…` : text;
}
