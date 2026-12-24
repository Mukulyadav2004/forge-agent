// Some models escape an edit once too often: every " arrives as \". Such an old_text matches nothing in the file, and
// such a new_text does not even compile. Forge takes the extra backslashes out, only where the file or the line itself
// proves that they cannot be meant. The user still reviews the result as a diff.
import { replaceMatched } from './match';

/** Languages in which \" is only possible inside a string. In a shell script or a config file it can stand alone. */
const CODE = /\.(?:pyi?|[cm]?[jt]sx?|java|kts?|go|rs|cc?|cpp|hpp?|cs|rb|swift|scala|php)$/iu;
/** One level of escaping less: \" becomes ", and \\\" becomes \". */
const plain = (text: string) => text.replace(/(\\\\)?\\(["'])/gu, (_, pair: string | undefined, quote: string) => pair ? `\\${quote}` : quote);

/** The whole text escaped once more, line breaks too: one long line of "\n    x = 1\n". A real \n stands inside quotes; the first one here does not. */
const unfolded = (text: string) => !text.includes('\n') && (text.match(/\\n/gu)?.length ?? 0) > 1 && /^(?:[^'"`\\]|\\["'])*\\n/u.test(text)
  ? text.replace(/\\(\\|n|t|r|"|')/gu, (_, code: string) => ({ n: '\n', t: '\t', r: '' }[code] ?? code)) : text;

/** A \" with no other quote before it on its line is outside every string, unless the line is inside a text that spans lines or is already in the file. */
function plainLines(path: string, text: string, source: string): string {
  const known = new Set(source.split(/\r?\n/u)), mark = /\.(?:[cm]?[jt]sx?|go)$/iu.test(path) ? /(?<!\\)`/gu : /(?<!\\)(?:"""|''')/gu;
  // The open mark of a text that spans lines, and whether its first line was repaired: then the lines up to its end need it too.
  let open: { mark: string; spoilt: boolean } | undefined;
  return text.split('\n').map(line => {
    const spoilt = !known.has(line) && (open ? open.spoilt : /^[^'"`]*\\["']/u.test(line));
    const result = spoilt ? plain(line) : line;
    for (const [found] of result.matchAll(mark)) { if (!open) open = { mark: found, spoilt }; else if (open.mark === found) open = undefined; }
    return result;
  }).join('\n');
}

/** The edit without its extra backslashes, or undefined when there is nothing to repair. */
export function repairQuoting(options: { path: string; source: string; oldText?: string; newText: string }): { oldText?: string; newText: string } | undefined {
  const { path, source, oldText, newText } = options;
  const found = (text: string) => { const result = replaceMatched({ source, oldText: text, newText: '' }); return result.ok || result.count > 0; };
  const old = oldText === undefined || found(oldText) ? oldText : [plain(oldText), unfolded(oldText)].find(text => text !== oldText && found(text)) ?? oldText;
  const next = CODE.test(path) ? unfolded(newText) !== newText ? unfolded(newText) : plainLines(path, newText, source) : old !== oldText ? plain(newText) : newText;
  return old === oldText && next === newText ? undefined : { ...(old !== undefined ? { oldText: old } : {}), newText: next };
}
export const QUOTING_NOTE = 'Your edit had backslashes before its quotes or line breaks (\\" or \\n), so Forge removed them. Write the text as it appears in the code.';
