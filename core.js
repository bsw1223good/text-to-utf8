// textenc core — inspect and convert small text files (CUE, SRT, ASS/SSA, VTT, LRC, M3U, TXT) to UTF-8.
// Detects BOMs and valid UTF-8; for legacy files it ranks candidate code pages and lets the user choose.
export const VERSION = "0.1.0";
export const MAX_BYTES = 20 * 1048576;
export const CANDIDATES = [
  { label: "windows-1251", name: "Cyrillic (Windows-1251)", script: /[Ѐ-ӿ]/ },
  { label: "koi8-r", name: "Cyrillic (KOI8-R)", script: /[Ѐ-ӿ]/ },
  { label: "windows-1252", name: "Western European (Windows-1252)", script: /[A-Za-zÀ-ÿ]/ },
  { label: "windows-1250", name: "Central European (Windows-1250)", script: /[A-Za-zÀ-ſ]/ },
  { label: "windows-1253", name: "Greek (Windows-1253)", script: /[Ͱ-Ͽ]/ },
  { label: "windows-1254", name: "Turkish (Windows-1254)", script: /[A-Za-zÀ-ſ]/ },
  { label: "shift_jis", name: "Japanese (Shift_JIS)", script: /[぀-ヿ一-鿿]/ },
  { label: "gbk", name: "Chinese Simplified (GBK)", script: /[一-鿿]/ },
  { label: "big5", name: "Chinese Traditional (Big5)", script: /[一-鿿]/ },
  { label: "euc-kr", name: "Korean (EUC-KR / CP949)", script: /[가-힣]/ },
];

export const MAX_FILES = 200,
  MAX_TOTAL = 100 * 1048576;
export function detectBom(b) {
  if (
    b.length >= 4 &&
    ((b[0] === 0xff && b[1] === 0xfe && b[2] === 0 && b[3] === 0) ||
      (b[0] === 0 && b[1] === 0 && b[2] === 0xfe && b[3] === 0xff))
  )
    return { bom: "utf-32", len: 4 };
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { bom: "utf-8", len: 3 };
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return { bom: "utf-16le", len: 2 };
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return { bom: "utf-16be", len: 2 };
  return null;
}
export function isUtf8(b) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return true;
  } catch {
    return false;
  }
}
const isAscii = (b) => {
  for (let i = 0; i < b.length; i++) if (b[i] > 0x7f) return false;
  return true;
};

// score a decoding: share of non-ASCII characters that belong to the code page's script and sit in "clean" words
// (a word mixing ASCII letters with letters of a non-Latin script is typical mojibake); replacement chars and controls are heavily penalised
export function score(text, script, latin) {
  let non = 0,
    good = 0,
    bad = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0xfffd || (c < 0x20 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x80 && c < 0xa0)) bad++;
    // non-ASCII symbols that are not letters and not ordinary punctuation (box drawing, maths, private use…) are a mojibake sign
    else if (
      c >= 0x80 &&
      !/[\p{L}\p{M}\p{N}\p{Zs}\u2010-\u2027\u00A0-\u00BF\u3000-\u303F\uFF01-\uFF65\u30FB]/u.test(ch)
    )
      bad += 0.5;
  }
  for (const word of text.split(/[^\p{L}]+/u)) {
    if (!word) continue;
    const hasAscii = /[A-Za-z]/.test(word);
    // real words do not switch from lower to upper case inside (\"ВпЮСЩ\"); random single-byte decodings of multibyte text do
    const caseMixed = /\p{Ll}\p{Lu}/u.test(word);
    // in Latin-script languages accented letters are a minority; a 3+ letter word made mostly of them is mojibake of another script
    const nonAscii = [...word].filter((c) => c.codePointAt(0) >= 0x80).length;
    const latinOdd = word.length >= 3 && nonAscii * 2 > [...word].length;
    for (const ch of word) {
      if (ch.codePointAt(0) < 0x80) continue;
      non++;
      if (script.test(ch) && (latin ? !latinOdd : !hasAscii) && !caseMixed) good++;
    }
  }
  if (!non && !bad) return 0;
  return (good - 5 * bad) / (non + bad);
}

// analyse one file: { kind: "utf8-bom"|"utf16-bom"|"utf8"|"ascii"|"legacy", ranked?: [{label,name,score,preview}] }
export function analyse(bytes) {
  if (bytes.length > MAX_BYTES) throw new Error(`The file is larger than ${MAX_BYTES / 1048576} MB.`);
  const bom = detectBom(bytes);
  if (bom && bom.bom === "utf-32") throw new Error("UTF-32 files are not supported.");
  if (!bom && bytes.includes(0))
    throw new Error(
      "This file contains NUL bytes; it may be UTF-16 without a byte order mark or not a text file. It was not converted.",
    );
  if (bom && bom.bom === "utf-8")
    return { kind: isUtf8(bytes.subarray(3)) ? "utf8-bom" : "invalid-utf8-bom", bom };
  if (bom) return { kind: "utf16-bom", bom };
  if (isAscii(bytes)) return { kind: "ascii" };
  if (isUtf8(bytes)) return { kind: "utf8" };
  const ranked = CANDIDATES.map((c) => {
    let text;
    try {
      text = new TextDecoder(c.label, { fatal: false }).decode(bytes);
    } catch {
      return null;
    }
    return { label: c.label, name: c.name, score: score(text, c.script, c.script.test("e")) };
  })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);
  return { kind: "legacy", ranked };
}

// decode with a chosen source; exactly one leading BOM of the file's own encoding is removed, everything else is kept.
// Conversion is strict: bytes that are invalid in the chosen encoding are rejected instead of being replaced.
export function decode(bytes, source) {
  const bom = detectBom(bytes);
  if (bom && bom.bom === "utf-32") throw new Error("UTF-32 files are not supported.");
  const strict = (label, b) => {
    try {
      return new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(b);
    } catch {
      throw new Error(`The file contains bytes that are not valid in ${label}. Choose another encoding.`);
    }
  };
  if (source === "auto-bom") {
    if (!bom) throw new Error("No byte order mark found.");
    return strict(bom.bom, bytes.subarray(bom.len));
  }
  if (source === "utf-8") return strict("utf-8", bom && bom.bom === "utf-8" ? bytes.subarray(3) : bytes);
  if (bom)
    throw new Error("This file has a byte order mark; it is read with the encoding the mark indicates.");
  return strict(source, bytes);
}

// encode as UTF-8, optionally with BOM; line endings are kept exactly as they are
export function encodeUtf8(text, withBom) {
  const body = new TextEncoder().encode(text);
  if (!withBom) return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(body, 3);
  return out;
}
