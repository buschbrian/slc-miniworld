// Opt-in Web Audio synthesis for subtle UI feedback (zero external audio files).
// Off by default; never opens an AudioContext until the user toggles sound on.

const STORAGE_KEY = "tinyslc.sound";

export function createSound() {
  let on = false;
  let ctx = null;
  let noiseBuf = null;

  try {
    on = localStorage.getItem(STORAGE_KEY) === "on";
  } catch {}

  function getCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) ctx = new AC();
    return ctx;
  }

  function getNoise(c) {
    if (noiseBuf) return noiseBuf;
    const len = Math.floor(c.sampleRate * 0.25);
    noiseBuf = c.createBuffer(1, len, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return noiseBuf;
  }

  function click(pitch = 1, force = false) {
    if (!on && !force) return;
    const c = getCtx();
    if (!c) return;
    if (c.state === "suspended") c.resume().catch(() => {});
    try {
      const t0 = c.currentTime + 0.004;
      const gain = c.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.08, t0 + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);
      gain.connect(c.destination);

      const src = c.createBufferSource();
      src.buffer = getNoise(c);
      const flt = c.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.value = 3200 * pitch;
      flt.Q.value = 1.6;
      src.connect(flt);
      flt.connect(gain);
      src.start(t0);
      src.stop(t0 + 0.03);
    } catch {}
  }

  function toggle() {
    on = !on;
    try {
      localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
    } catch {}
    if (on) click(1.2, true);
    return on;
  }

  return {
    isOn: () => on,
    toggle,
    click,
  };
}
