// iOS can grant media permission per element, so reuse the gesture-primed player.
let player;
let sequence = 0;
let primed = false;

export function primeVoice(event) {
  if (primed || !event.isTrusted) return;
  primed = true;
  player ??= new Audio();
  if (!player.src) player.src = "data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";
  void player.play().catch(() => { primed = false; });
}

export async function playWordVoice(call, word, type, signal, fallback = false) {
  const id = ++sequence;
  player ??= new Audio();
  player.pause();
  signal.addEventListener("abort", () => { if (id === sequence) player.pause(); }, { once: true });
  for (const accent of fallback ? [1, 2] : [type]) {
    try {
      const data = await call("voice", { word, type: accent });
      if (signal.aborted || id !== sequence) return;
      const url = new URL(data?.url);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("发音地址无效");
      player.src = url.href;
      await player.play();
      primed = true;
      return;
    } catch (error) {
      if (signal.aborted || id !== sequence) return;
      if (!fallback || accent === 2 || error.name === "NotAllowedError") throw error;
    }
  }
}
