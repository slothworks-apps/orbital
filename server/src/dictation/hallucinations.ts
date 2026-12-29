/**
 * Whisper fills silence at the end of a recording with endings it learned
 * from subtitled video: a subtitler's credit, a thank-you for watching. The
 * voice-activity model cuts most silence before it gets that far; what still
 * slips through is dropped here, from the end of the transcript only, as
 * whole segments — never words inside one.
 */

/**
 * The endings, whole: a segment is dropped only when it is one of these,
 * compared normalized as `normalize` does. A credit is listed with its name,
 * so a sentence that only starts like one stays.
 */
const ENDINGS = new Set(
  [
    'Titulky vytvořil JohnyX',
    'Děkuji za pozornost',
    'Thank you for watching',
    'Subtitles by the Amara.org community',
  ].map(normalize),
);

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
  return ENDINGS.has(normalize(text));
}

/** The transcript's text without the invented endings at its end. */
export function dropHallucinations(segments: { text: string }[]): string {
  const texts = segments.map(({ text }) => text.trim()).filter(Boolean);
  while (texts.length > 0 && isEnding(texts[texts.length - 1])) texts.pop();
  return texts.join(' ');
}
