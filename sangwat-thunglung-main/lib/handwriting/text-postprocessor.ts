// Tidies what the handwriting model read, without inventing anything:
// Thai digits -> 0-9, letters that look like digits inside a number (O -> 0, l/I -> 1), extra spaces.

const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙'
const LOOKALIKE: Record<string, string> = { O: '0', o: '0', D: '0', l: '1', I: '1', '|': '1', Z: '2', S: '5', B: '8' }

function fixNumber(token: string) {
  // only touch a token that is mostly digits already ("1O0" -> "100", "l5" -> "15")
  const digits = (token.match(/\d/g) ?? []).length
  const look = [...token].filter((c) => c in LOOKALIKE).length
  if (!digits || digits < look || !/^[\dOolIDZSB|.,]+$/.test(token)) return token
  return [...token].map((c) => LOOKALIKE[c] ?? c).join('')
}

export function tidyLine(text: string) {
  return text
    .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
    // "ํ" + "า" looks the same as "ำ" but is not the same text: product names would not match
    .replace(/\u0e4d\u0e32/g, '\u0e33')
    .split(/\s+/)
    .map(fixNumber)
    .join(' ')
    // "1 ,500" / "1, 500" -> "1,500"
    .replace(/(\d)\s*,\s*(\d{3})\b/g, '$1,$2')
    .replace(/\s+/g, ' ')
    .trim()
}

/** pieces of the same line (read separately) -> one text line each */
export function joinPieces(texts: string[], lineOf: number[]) {
  const lines: string[][] = []
  texts.forEach((t, i) => { (lines[lineOf[i]] ??= []).push(t) })
  return lines
    .map((parts) => tidyLine((parts ?? []).join(' ')))
    // lines made of punctuation only are smudges
    .filter((l) => /[\p{L}\d]/u.test(l))
}
