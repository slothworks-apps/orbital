/**
 * Whisper fills silence at the end of a recording with endings it learned
 * from subtitled video: a subtitler's credit, a thank-you for watching. The
 * voice-activity model cuts most silence before it gets that far; what still
 * slips through is dropped here, from the end of the transcript only, as
 * whole segments — never words inside one.
 */

type Ending = {
  /** The ending's words; compared normalized, as `normalize` does. */
  words: string;
  /** Followed by a name ("Titulky vytvořil …"): up to `MAX_NAME_WORDS` more words count as the ending. */
  named?: true;
};

/** The most words a named ending's name runs to; a longer segment is a sentence of the user's. */
const MAX_NAME_WORDS = 4;

const ENDINGS: Ending[] = (
  [
    { words: 'Titulky vytvořil', named: true },
    { words: 'Děkuji za pozornost' },
    { words: 'Thank you for watching' },
    { words: 'Subtitles by', named: true },
  ] satisfies Ending[]
).map((ending): Ending => ({ ...ending, words: normalize(ending.words) }));

/** Lower case, without diacritics, punctuation or repeated spaces. */
function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function isEnding(text: string): boolean {
  const said = normalize(text);
  return ENDINGS.some(({ words, named }) => {
    if (said === words) return true;
    if (!named || !said.startsWith(`${words} `)) return false;
    return said.slice(words.length + 1).split(' ').length <= MAX_NAME_WORDS;
  });
}

/** The transcript's text without the invented endings at its end. */
export function dropHallucinations(segments: { text: string }[]): string {
  const texts = segments.map(({ text }) => text.trim()).filter(Boolean);
  while (texts.length > 0 && isEnding(texts[texts.length - 1])) texts.pop();
  return texts.join(' ');
}
