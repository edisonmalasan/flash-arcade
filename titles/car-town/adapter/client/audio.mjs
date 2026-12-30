// All sound is synthesized with Web Audio; there are no sample files.
let ctx, master, engine;
let muted = false;

export function unlock() {
  if (!ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    ctx = new Ctx();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.35;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume();
}

export function setMuted(value) {
  muted = value;
  if (master) master.gain.value = value ? 0 : 0.35;
}

function tone(freq, duration, type = "square", gain = 0.2, delay = 0, slide = 1) {
  if (!ctx) return;
  const at = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  osc.frequency.exponentialRampToValueAtTime(freq * slide, at + duration);
  amp.gain.setValueAtTime(gain, at);
  amp.gain.exponentialRampToValueAtTime(0.001, at + duration);
  osc.connect(amp).connect(master);
  osc.start(at);
  osc.stop(at + duration);
}

export const sfx = {
  click: () => tone(320, 0.05, "square", 0.1),
  coin: () => { tone(988, 0.08, "square", 0.15); tone(1319, 0.22, "square", 0.15, 0.08); },
  wrench: () => { tone(180, 0.07, "sawtooth", 0.25, 0, 0.5); tone(150, 0.07, "sawtooth", 0.25, 0.14, 0.5); },
  error: () => tone(140, 0.18, "sawtooth", 0.2, 0, 0.7),
  buy: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.16, "triangle", 0.3, i * 0.07)),
  lamp: () => tone(440, 0.12, "square", 0.2),
  green: () => tone(880, 0.3, "square", 0.25),
  shift: (perfect) => { tone(90, 0.12, "sawtooth", 0.35, 0, 0.4); if (perfect) tone(1568, 0.18, "triangle", 0.3, 0.04); },
  win: () => [523, 523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, "square", 0.18, i * 0.11)),
  lose: () => [392, 330, 262].forEach((f, i) => tone(f, 0.28, "triangle", 0.3, i * 0.18)),
};

export function engineStart() {
  if (!ctx || engine) return;
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const amp = ctx.createGain();
  osc.type = "sawtooth";
  osc.frequency.value = 50;
  filter.type = "lowpass";
  filter.frequency.value = 500;
  amp.gain.value = 0.18;
  osc.connect(filter).connect(amp).connect(master);
  osc.start();
  engine = { osc, filter };
}

export function engineRev(rpm) {
  if (!engine) return;
  engine.osc.frequency.setTargetAtTime(45 + rpm * 150, ctx.currentTime, 0.03);
  engine.filter.frequency.setTargetAtTime(300 + rpm * 1400, ctx.currentTime, 0.03);
}

export function engineStop() {
  engine?.osc.stop();
  engine = null;
}
