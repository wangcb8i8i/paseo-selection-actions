/**
 * Rough token count shared by the daemon and the cards: CJK characters count
 * as one token each, other characters average 3.5 per token, rounded up to ten.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isCjk(code)) cjk += 1;
    else other += 1;
  }
  if (cjk === 0 && other === 0) return 0;
  return Math.ceil((cjk + other / 3.5) / 10) * 10;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}
