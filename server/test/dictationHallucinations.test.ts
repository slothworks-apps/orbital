import { describe, it, expect } from 'vitest';
import { dropHallucinations } from '../src/dictation/hallucinations.js';

const seg = (...texts: string[]) => texts.map((text) => ({ text }));

describe('dropHallucinations', () => {
  it('drops a recording that is nothing but an invented credit', () => {
    expect(dropHallucinations(seg(' Titulky vytvořil JohnyX.'))).toBe('');
  });

  it('drops an invented ending and joins what came before', () => {
    expect(dropHallucinations(seg(' Commitni to.', ' A pak pushni.', ' Titulky vytvořil JohnyX.'))).toBe(
      'Commitni to. A pak pushni.',
    );
  });

  it('drops several invented endings in a row', () => {
    expect(dropHallucinations(seg(' Hotovo.', ' Děkuji za pozornost.', ' Thank you for watching!'))).toBe('Hotovo.');
  });

  it('ignores case, punctuation and diacritics', () => {
    expect(dropHallucinations(seg(' Hotovo.', 'titulky vytvoril johnyx'))).toBe('Hotovo.');
    expect(dropHallucinations(seg(' Hotovo.', ' DĚKUJI, ZA POZORNOST!!'))).toBe('Hotovo.');
    expect(dropHallucinations(seg(' Done.', ' — Subtitles by the Amara.org community —'))).toBe('Done.');
  });

  it('keeps the phrase inside a sentence', () => {
    expect(dropHallucinations(seg(' Napiš do README, že titulky vytvořil JohnyX.'))).toBe(
      'Napiš do README, že titulky vytvořil JohnyX.',
    );
    expect(dropHallucinations(seg(' Řekni mu thank you for watching a skonči.'))).toBe(
      'Řekni mu thank you for watching a skonči.',
    );
  });

  it('keeps a sentence that only starts like a credit', () => {
    expect(dropHallucinations(seg(' Titulky vytvořil Petr, ale chyběla v nich polovina vět.'))).toBe(
      'Titulky vytvořil Petr, ale chyběla v nich polovina vět.',
    );
    expect(dropHallucinations(seg(' Hotovo.', ' Subtitles by default are off.'))).toBe(
      'Hotovo. Subtitles by default are off.',
    );
    expect(dropHallucinations(seg(' Hotovo.', ' Titulky vytvořil Petr minulý týden.'))).toBe(
      'Hotovo. Titulky vytvořil Petr minulý týden.',
    );
  });

  it('keeps a phrase that is not the ending', () => {
    expect(dropHallucinations(seg(' Děkuji za pozornost.', ' A teď to mergni.'))).toBe(
      'Děkuji za pozornost. A teď to mergni.',
    );
  });

  it("keeps a credit's opening words without its name", () => {
    expect(dropHallucinations(seg(' Ok.', ' Titulky vytvořil'))).toBe('Ok. Titulky vytvořil');
  });

  it('returns nothing for no segments and skips empty ones', () => {
    expect(dropHallucinations([])).toBe('');
    expect(dropHallucinations(seg(' Ahoj.', '  ', ' světe.'))).toBe('Ahoj. světe.');
  });

  it('drops the German, French and Spanish subtitle credits, whole only', () => {
    expect(dropHallucinations(seg(' Fertig.', ' Untertitel im Auftrag des ZDF, 2017'))).toBe('Fertig.');
    expect(dropHallucinations(seg(' Fertig.', ' Untertitelung des ZDF, 2020'))).toBe('Fertig.');
    expect(dropHallucinations(seg(' C\'est fait.', " Sous-titres réalisés par la communauté d'Amara.org"))).toBe('C\'est fait.');
    expect(dropHallucinations(seg(' Listo.', ' Subtítulos realizados por la comunidad de Amara.org'))).toBe('Listo.');
    // A sentence that only starts like a credit stays.
    expect(dropHallucinations(seg(' Untertitel im Auftrag des ZDF sind wichtig.'))).toBe('Untertitel im Auftrag des ZDF sind wichtig.');
  });
});
