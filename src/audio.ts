let ctx: AudioContext | null = null;
let muted = true;
let bpm = 96;
let layers = 0;
let step = 0;
let timer: number | null = null;
let running = false;

function context(): AudioContext {
  if (!ctx) ctx = new AudioContext();
  return ctx;
}

export function unlockAudio() {
  const audio = context();
  if (audio.state === "suspended") audio.resume().catch(() => undefined);
}

function blip(freq: number, dur: number, peak: number, when: number, type: OscillatorType = "square") {
  const audio = context();
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), when + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  osc.connect(gain);
  gain.connect(audio.destination);
  osc.start(when);
  osc.stop(when + dur + 0.02);
}

function hat(when: number) {
  const audio = context();
  const length = Math.floor(audio.sampleRate * 0.04);
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const noise = audio.createBufferSource();
  noise.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 1800;
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.03, when);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.04);
  noise.connect(filter);
  filter.connect(gain);
  gain.connect(audio.destination);
  noise.start(when);
  noise.stop(when + 0.05);
}

function beat(index: number) {
  if (muted) return;
  const audio = context();
  const when = audio.currentTime + 0.02;
  const root = 55 * (1 + (index % 8 === 4 ? 0.5 : 0));
  blip(root, 0.09, 0.035, when);
  if (layers >= 1 && index % 2 === 0) blip(220 + (index % 8) * 12, 0.06, 0.018, when);
  if (layers >= 2 && index % 2 === 1) hat(when);
  if (layers >= 3 && index % 8 === 6) blip(523.25, 0.07, 0.016, when, "square");
}

function loop() {
  if (!running) return;
  beat(step);
  step = (step + 1) % 16;
  const eighth = 60 / Math.max(88, bpm) / 2;
  timer = window.setTimeout(loop, eighth * 1000);
}

export function syncBed(round: number, streak: number, enabled: boolean) {
  muted = !enabled;
  bpm = Math.min(138, 92 + Math.min(20, round) + Math.min(18, streak));
  layers = streak >= 10 ? 3 : streak >= 6 ? 2 : streak >= 3 ? 1 : 0;
  if (!enabled) {
    stopBed();
    return;
  }
  unlockAudio();
  if (running) return;
  running = true;
  loop();
}

export function stopBed() {
  running = false;
  if (timer != null) window.clearTimeout(timer);
  timer = null;
}

export function playTone(freq: number, dur = 0.16) {
  const audio = context();
  if (audio.state === "suspended") audio.resume().catch(() => undefined);
  const eighth = 60 / Math.max(88, bpm) / 2;
  const into = audio.currentTime % eighth;
  const wait = into > eighth - 0.07 ? eighth - into : 0;
  blip(freq, dur, 0.07, audio.currentTime + wait);
}

export function playFail() {
  playTone(98, 0.22);
  window.setTimeout(() => playTone(73, 0.28), 90);
}

export function playOk() {
  playTone(523.25, 0.08);
  window.setTimeout(() => playTone(659.25, 0.12), 70);
}

export function buzz(kind: "tap" | "streak" | "fail" | "phase") {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  const pattern = { tap: 12, streak: [10, 24, 14], fail: [18, 36, 18], phase: [8, 20, 8, 24] }[kind];
  navigator.vibrate(pattern);
}

export function setIntensity(level: number) {
  layers = level >= 10 ? 3 : level >= 6 ? 2 : level >= 3 ? 1 : 0;
  bpm = Math.min(138, 92 + Math.min(18, level));
}

export function streakHit(streak: number) {
  playTone(440 + streak * 18, 0.08);
  if (streak >= 3) window.setTimeout(() => playTone(660, 0.09), 50);
  if (streak >= 6) window.setTimeout(() => playTone(880, 0.1), 100);
}
