import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { analyse, decode, encodeUtf8, detectBom } from "./core.js";
let n = 0;
const t = (name, fn) => {
  try {
    fn();
    n++;
  } catch (e) {
    console.log("FAIL:", name);
    console.log(e);
    process.exit(1);
  }
};
// real legacy bytes produced by the system iconv (not by our own code)
const iconv = (text, enc) =>
  new Uint8Array(execFileSync("iconv", ["-f", "UTF-8", "-t", enc], { input: text }));
const cue =
  'PERFORMER "Город 312"\r\nTITLE "Без вариантов"\r\nFILE "Город 312 - Без вариантов.flac" WAVE\r\n  TRACK 01 AUDIO\r\n    TITLE "Вне зоны доступа"\r\n    INDEX 01 00:00:00\r\n';
t("Windows-1251 CUE (iconv) ranks 1251 first and converts exactly", () => {
  const b = iconv(cue, "WINDOWS-1251");
  const a = analyse(b);
  assert.equal(a.kind, "legacy");
  assert.equal(a.ranked[0].label, "windows-1251");
  assert.equal(decode(b, "windows-1251"), cue);
  assert.deepEqual([...encodeUtf8(decode(b, "windows-1251"), false)], [...Buffer.from(cue, "utf8")]);
});
for (const [text, enc, label] of [
  ["Café crème, Noël, déjà vu, Ångström", "WINDOWS-1252", "windows-1252"],
  ["こんにちは、世界。カタカナとひらがな", "SHIFT_JIS", "shift_jis"],
  ["你好世界，这是简体中文字幕", "GBK", "gbk"],
  ["안녕하세요 자막 파일입니다", "EUC-KR", "euc-kr"],
  ["Καλημέρα κόσμε, ελληνικά", "WINDOWS-1253", "windows-1253"],
])
  t(`${label} (iconv) ranked among the top 3 suggestions with full score`, () => {
    const b = iconv(text, enc);
    const a = analyse(b);
    assert.equal(a.kind, "legacy");
    const top = a.ranked.slice(0, 3);
    assert.ok(
      top.some((r) => r.label === label && r.score === a.ranked[0].score),
      JSON.stringify(top),
    );
    assert.equal(decode(b, label), text);
  });
t("UTF-8 with BOM (ASS) is detected and the BOM is removed when saving without BOM", () => {
  const ass = "[Script Info]\nTitle: Тест\n";
  const b = encodeUtf8(ass, true);
  assert.equal(analyse(b).kind, "utf8-bom");
  const out = encodeUtf8(decode(b, "utf-8"), false);
  assert.equal(detectBom(out), null);
  assert.equal(Buffer.from(out).toString("utf8"), ass);
});
t("UTF-16 LE/BE with BOM (iconv) converts to UTF-8", () => {
  for (const enc of ["UTF-16LE", "UTF-16BE"]) {
    const raw = iconv("1\n00:00:01,000 --> 00:00:02,000\nПривет\n", enc);
    const bom = enc === "UTF-16LE" ? [0xff, 0xfe] : [0xfe, 0xff];
    const b = new Uint8Array([...bom, ...raw]);
    assert.equal(analyse(b).kind, "utf16-bom");
    assert.equal(decode(b, "auto-bom"), "1\n00:00:01,000 --> 00:00:02,000\nПривет\n");
  }
});
t("plain UTF-8 and ASCII recognised; CRLF preserved; size limit", () => {
  assert.equal(analyse(Buffer.from("Привет")).kind, "utf8");
  assert.equal(analyse(Buffer.from("abc")).kind, "ascii");
  assert.equal(Buffer.from(encodeUtf8("a\r\nb", false)).toString(), "a\r\nb");
  assert.throws(() => analyse(new Uint8Array(21 * 1048576)), /larger/);
});

// ---- R2 regression (GPT R1) ----
t("TE-01: conversion is strict — bytes invalid in the chosen encoding are rejected", () => {
  const sjis = iconv("こんにちは", "SHIFT_JIS");
  const bad = new Uint8Array([...sjis, 0x81]);
  assert.throws(() => decode(bad, "shift_jis"), /not valid in shift_jis/);
});
t("TE-02: UTF-32 BOMs and NUL-containing BOM-less input are rejected", () => {
  assert.throws(() => analyse(Uint8Array.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])), /UTF-32/);
  assert.throws(() => analyse(Uint8Array.from([0, 0, 0xfe, 0xff, 0, 0, 0, 0x41])), /UTF-32/);
  assert.throws(() => analyse(iconv("Hello", "UTF-16LE")), /NUL bytes/);
});
t("TE-03: exactly one BOM is removed; a following U+FEFF character is preserved", () => {
  const b = new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x41]);
  assert.equal(decode(b, "utf-8"), "﻿A");
  assert.deepEqual([...encodeUtf8(decode(b, "utf-8"), false)], [0xef, 0xbb, 0xbf, 0x41]);
  assert.equal(decode(new Uint8Array([0xff, 0xfe, 0xff, 0xfe, 0x41, 0]), "auto-bom"), "﻿A");
});
t(
  "TE-04: BOM-less valid UTF-8 can still be read with another chosen encoding; BOM files keep their own",
  () => {
    const amb = new Uint8Array(Buffer.from("Ã©tÃ©", "latin1"));
    assert.equal(analyse(amb).kind, "utf8");
    assert.equal(decode(amb, "windows-1252"), "Ã©tÃ©");
    assert.throws(() => decode(encodeUtf8("x", true), "windows-1251"), /byte order mark/);
  },
);
// async regression for TE-R2-01
const { readBatch } = await import("./batch.js");
{
  let req = 1;
  const slowFail = {
    name: "old.cue",
    size: 10,
    arrayBuffer: () => new Promise((_, rej) => setTimeout(() => rej(new Error("gone")), 30)),
  };
  const okFile = (name, text) => ({
    name,
    size: text.length,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  });
  const p1 = readBatch([slowFail], () => req === 1);
  req = 2;
  const b2 = await readBatch([okFile("new.srt", "1\nhello\n")], () => req === 2);
  const b1 = await p1;
  assert.equal(b1, null);
  assert.equal(b2.length, 1);
  assert.equal(b2[0].name, "new.srt");
  req = 3;
  const b3 = await readBatch([slowFail, okFile("a.txt", "x")], () => req === 3);
  assert.equal(b3[0].error, "The file could not be read.");
  assert.equal(b3[1].a.kind, "ascii");
  n++;
}
console.log(`ALL OK (${n} tests)`);
