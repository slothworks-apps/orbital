import { describe, expect, it } from 'vitest'
import { insertDictated, landingPlace, removeDictated } from '../lib/dictation/insert'

const TT = 'Fallback pryč je dobře. Pak pusť celou sadu.'
const AT = 23 // after "dobře."
const IN = 'Ještě přidej test.'

describe('insertDictated', () => {
  it('adds a space on each side of a caret in the middle, only where one is missing', () => {
    // canvas 83c-2: the caret right after "dobře." and before " Pak".
    const { doc, range } = insertDictated(TT, AT, IN)
    expect(doc).toBe('Fallback pryč je dobře. Ještě přidej test. Pak pusť celou sadu.')
    // The space after the dictation was already there; only the one before is added.
    expect(range.inserted).toBe(' Ještě přidej test.')
    expect(doc.slice(range.words.from, range.words.to)).toBe(IN)
  })

  it('adds the trailing space when the text after the caret starts a word', () => {
    expect(insertDictated('ab cd', 3, 'X').doc).toBe('ab X cd')
  })

  it('adds no space before punctuation or at either end of the text', () => {
    expect(insertDictated('Hotovo.', 6, 'X').doc).toBe('Hotovo X.')
    expect(insertDictated('Hotovo', 0, 'X').doc).toBe('X Hotovo')
    expect(insertDictated('', null, 'X').doc).toBe('X')
  })

  it('appends after the draft when there is no caret', () => {
    const { doc, range } = insertDictated('Tohle je v pořádku.', null, IN)
    expect(doc).toBe(`Tohle je v pořádku. ${IN}`)
    expect(range.to).toBe(doc.length)
  })

  it('never doubles a space the draft already ends with', () => {
    expect(insertDictated('Tohle ', null, 'X').doc).toBe('Tohle X')
  })

  it('lands after the word when the caret is inside one', () => {
    expect(landingPlace('Fallback pryč', 4)).toBe(8)
    expect(insertDictated('Fallback pryč', 4, 'X').doc).toBe('Fallback X pryč')
  })

  it('keeps the words as transcribed: capitals and full stops stay', () => {
    expect(insertDictated('a', null, '  Ano.  ').doc).toBe('a Ano.')
  })

  it('a second dictation after the first lands after it (the mic adds)', () => {
    const first = insertDictated('Draft.', null, 'One.')
    const second = insertDictated(first.doc, first.range.to, 'Two.')
    expect(second.doc).toBe('Draft. One. Two.')
  })
})

describe('removeDictated', () => {
  it('takes out exactly the dictated range and the spaces it brought', () => {
    const { doc, range } = insertDictated(TT, AT, IN)
    expect(removeDictated(doc, range)).toBe(TT)
  })

  it('is null once the text inside the range was edited', () => {
    const { doc, range } = insertDictated(TT, AT, IN)
    const edited = doc.slice(0, range.words.from + 2) + 'x' + doc.slice(range.words.from + 2)
    expect(removeDictated(edited, range)).toBeNull()
  })

  it('Record again replaces only the last range', () => {
    const first = insertDictated('Draft.', null, 'One.')
    const second = insertDictated(first.doc, first.range.to, 'Two.')
    const removed = removeDictated(second.doc, second.range)
    expect(removed).toBe('Draft. One.')
    const again = insertDictated(removed!, second.range.from, 'Three.')
    expect(again.doc).toBe('Draft. One. Three.')
  })
})
