import assert from "node:assert/strict";
import { test } from "node:test";
import { playWordVoice, primeVoice } from "../src/voice.js";

test("automatic playback prefers US, falls back to UK, and ignores stale cards", async (t) => {
  const played = [];
  let players = 0;
  globalThis.Audio = class {
    constructor() { players++; }
    pause() {}
    async play() { played.push(this.src); }
  };
  t.after(() => { delete globalThis.Audio; });
  const source = (word, type) => ({ url: `https://example.test/${word}-${type}.mp3` });
  const request = async (_, { word, type }) => source(word, type);
  primeVoice({ isTrusted: true });
  assert.ok(played.shift().startsWith("data:audio/wav;"));

  const accents = [];
  await playWordVoice(async (_, { word, type }) => {
    accents.push(type);
    return type === 1 ? {} : source(word, type);
  }, "first", 1, new AbortController().signal, true);
  assert.deepEqual(accents, [1, 2]);
  assert.deepEqual(played, [source("first", 2).url]);

  const old = new AbortController();
  let resolveOld;
  const stale = playWordVoice(() => new Promise((resolve) => { resolveOld = resolve; }), "old", 1, old.signal, true);
  old.abort();
  await playWordVoice(request, "next", 1, new AbortController().signal, true);
  resolveOld(source("old", 1));
  await stale;
  assert.deepEqual(played, [source("first", 2).url, source("next", 1).url]);
  assert.equal(players, 1, "automatic and manual paths reuse the primed element");
});
