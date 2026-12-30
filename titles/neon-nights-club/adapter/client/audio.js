// Original procedural club music: every note here is synthesized with Web Audio.
// Each track is a 4-bar loop on a 16th-note grid.

const TRACKS = {
  synthwave: {
    roots: [45, 41, 48, 43], third: [3, 4, 4, 4],
    kick: "x...x...x...x...", snare: "....x.......x...", hat: "..x...x...x...x.",
    bass: "0.0.0.0.0.0.0.0.", bassWave: "sawtooth", chord: "x...............", chordLength: 14,
    lead: "0.7.c.7.0.7.c.7.",
  },
  deephouse: {
    roots: [43, 43, 39, 41], third: [3, 3, 4, 3],
    kick: "x...x...x...x...", snare: "....c.......c...", hat: "..x...x...x...x.",
    bass: "...0..0....0..7.", bassWave: "sine", chord: "...x......x.....", chordLength: 3,
    lead: "................",
  },
  nudisco: {
    roots: [40, 45, 38, 43], third: [3, 3, 3, 4],
    kick: "x...x...x...x...", snare: "....x.......x...", hat: "xxoxxxoxxxoxxxox",
    bass: "0.c.0.c.0.c.0.c.", bassWave: "triangle", chord: "..x...x...x...x.", chordLength: 1.5,
    lead: "............7.a.",
  },
  electrofunk: {
    roots: [36, 36, 41, 34], third: [3, 3, 3, 4],
    kick: "x..x..x...x.....", snare: "....c.......c..c", hat: "x.xxx.x.x.xxx.x.",
    bass: "0..0c.7..a0..c..", bassWave: "square", chord: ".......x.....x..", chordLength: 1,
    lead: "......c.........",
  },
};

const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

export function createAudio(isMuted) {
  let context;
  let master;
  let noise;
  let timer;
  let step = 0;
  let nextTime = 0;
  let startTime = 0;
  let muted = isMuted;
  let genre = "synthwave";
  let bpm = 100;
  let dropping = false;

  function envelope(time, peak, length, destination = master) {
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(peak, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + length);
    gain.connect(destination);
    return gain;
  }

  function tone(type, midi, time, length, peak, cutoff) {
    const osc = context.createOscillator();
    osc.type = type;
    osc.frequency.value = hz(midi);
    const gain = envelope(time, peak, length);
    if (cutoff) {
      const filter = context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = cutoff;
      osc.connect(filter).connect(gain);
    } else {
      osc.connect(gain);
    }
    osc.start(time);
    osc.stop(time + length + 0.05);
  }

  function hiss(time, length, peak, type, frequency) {
    const source = context.createBufferSource();
    source.buffer = noise;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    source.connect(filter).connect(envelope(time, peak, length));
    source.start(time);
    source.stop(time + length + 0.05);
  }

  function kick(time) {
    const osc = context.createOscillator();
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(45, time + 0.12);
    osc.connect(envelope(time, 0.8, 0.26));
    osc.start(time);
    osc.stop(time + 0.3);
  }

  function schedule(index, time, sixteenth) {
    const track = TRACKS[genre];
    const bar = Math.floor(index / 16) % 4;
    const i = index % 16;
    const root = track.roots[bar];
    if (track.kick[i] === "x") kick(time);
    if (track.snare[i] === "x") hiss(time, 0.16, 0.3, "bandpass", 1800);
    if (track.snare[i] === "c") hiss(time, 0.11, 0.35, "bandpass", 1100);
    if (track.hat[i] === "x") hiss(time, 0.035, 0.13, "highpass", 8000);
    if (track.hat[i] === "o") hiss(time, 0.14, 0.1, "highpass", 7000);
    const bass = track.bass[i];
    if (bass !== ".") tone(track.bassWave, root + parseInt(bass, 16), time, sixteenth * 1.7, 0.22, 900);
    if (track.chord[i] === "x") {
      for (const interval of [12, 12 + track.third[bar], 19, 22]) {
        tone("sawtooth", root + interval, time, sixteenth * track.chordLength, 0.035, dropping ? 3200 : 1500);
      }
    }
    const lead = track.lead[i];
    if (lead !== "." || (dropping && i % 2 === 0)) {
      const interval = lead === "." ? [12, 7, 0, 7][(i / 2) % 4] : parseInt(lead, 16);
      tone("square", root + 24 + interval, time, sixteenth * 1.2, dropping ? 0.07 : 0.04, 2600);
    }
  }

  function tick() {
    const sixteenth = 60 / bpm / 4;
    // Background tabs throttle timers; skip the missed notes instead of bursting them.
    if (nextTime < context.currentTime) nextTime = context.currentTime;
    while (nextTime < context.currentTime + 0.15) {
      schedule(step, nextTime, sixteenth);
      nextTime += sixteenth;
      step += 1;
    }
  }

  return {
    /** Call from a user gesture; browsers block audio until then. */
    start() {
      if (context) {
        context.resume();
        return;
      }
      const Context = window.AudioContext ?? window.webkitAudioContext;
      if (!Context) return;
      context = new Context();
      master = context.createGain();
      master.gain.value = muted ? 0 : 0.6;
      master.connect(context.createDynamicsCompressor()).connect(context.destination);
      noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      nextTime = startTime = context.currentTime + 0.05;
      timer = setInterval(tick, 40);
    },
    setTrack(nextGenre, nextBpm) {
      if (nextGenre === genre && nextBpm === bpm) return;
      genre = nextGenre;
      bpm = nextBpm;
      step = 0;
      if (context) startTime = nextTime;
    },
    setDrop(active) {
      if (active && !dropping && context) {
        // Riser sweep into the drop.
        const osc = context.createOscillator();
        osc.type = "sawtooth";
        const now = context.currentTime;
        osc.frequency.setValueAtTime(110, now);
        osc.frequency.exponentialRampToValueAtTime(1760, now + 1.4);
        osc.connect(envelope(now, 0.14, 1.5));
        osc.start(now);
        osc.stop(now + 1.6);
        hiss(now + 1.4, 1.2, 0.4, "highpass", 3000);
      }
      dropping = active;
    },
    setMuted(value) {
      muted = value;
      if (master) master.gain.value = muted ? 0 : 0.6;
    },
    /** Beat position, following the audio clock when it is running. */
    beat() {
      const running = context?.state === "running" && timer;
      const seconds = running ? Math.max(0, context.currentTime - startTime) : performance.now() / 1000;
      return seconds * (bpm / 60);
    },
  };
}
