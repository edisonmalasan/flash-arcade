import { AiRival, Game, GhostRival, HIDDEN, MATCH_MS, SHAPES, TYPES } from "./engine.js";

const $ = id => document.getElementById(id);
const THEMES = {
  classic: ["#37d6ff", "#ffd23f", "#b06bff", "#4ce07a", "#ff4d5e", "#4c7dff", "#ff9a3c"],
  neon: ["#00fff0", "#f7ff00", "#ff00e5", "#39ff14", "#ff2a6d", "#3d5afe", "#ff7b00"],
  candy: ["#8fd8ff", "#ffe49a", "#d7b0ff", "#a8efb8", "#ff9fb0", "#a9bcff", "#ffc59a"],
  mono: ["#f4f4f5", "#d4d4d8", "#a1a1aa", "#e4e4e7", "#b4b4bc", "#8b8b94", "#c8c8ce"],
};
const ITEMS = {
  energy_refill: "Energy +10", ticket_pack: "Tickets +3", theme_classic: "Classic blocks",
  theme_neon: "Neon blocks", theme_candy: "Candy blocks", theme_mono: "Mono blocks",
};

let profile = { coins: 0, energy: 0, tickets: 0, stars: 0, rank: 1, theme: "classic", themes: ["classic"] };
let shop = {};
let match = null;
let chosenRank = null;

// ---------- server ----------
async function api(path, body) {
  const response = await fetch(path, body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status === 401 ? "Session ended. Relaunch from the Hub." : data.code || "Request failed");
  return data;
}

function setProfile(next) {
  profile = next;
  const wallet = $("wallet");
  wallet.replaceChildren(...[["Coins", next.coins], ["Energy", next.energy], ["Tickets", next.tickets], ["Rank", next.rank], ["Stars", next.stars]]
    .map(([name, value]) => el("span", {}, `${name} `, el("b", {}, value))));
}

async function refresh() {
  const data = await api("api/profile");
  shop = data.shop;
  setProfile(data.profile);
}

// ---------- sound ----------
let audio = null;
let muted = false;
try { muted = localStorage.getItem("bb-muted") === "1"; } catch { /* storage blocked */ }

function tone(freq, length = 0.06, { type = "square", gain = 0.05, at = 0, to = freq } = {}) {
  if (muted || !audio) return;
  const start = audio.currentTime + at;
  const osc = audio.createOscillator();
  const vol = audio.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  osc.frequency.exponentialRampToValueAtTime(to, start + length);
  vol.gain.setValueAtTime(gain, start);
  vol.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(vol).connect(audio.destination);
  osc.start(start);
  osc.stop(start + length);
}

const arpeggio = (notes, step, options) => notes.forEach((note, i) => tone(note, step * 1.6, { ...options, at: i * step }));
const sfx = {
  move: () => tone(220, 0.03, { gain: 0.025 }),
  rotate: () => tone(330, 0.05, { to: 440, gain: 0.035 }),
  hold: () => tone(260, 0.08, { type: "triangle", to: 520 }),
  drop: () => tone(140, 0.09, { type: "triangle", to: 50, gain: 0.14 }),
  clear: lines => arpeggio([523, 659, 784, 1047].slice(0, lines + 1), 0.05, {}),
  combo: n => tone(440 * 2 ** (Math.min(n, 12) / 12), 0.14, { type: "sawtooth", at: 0.12 }),
  attack: () => tone(880, 0.12, { to: 220, type: "sawtooth", gain: 0.03 }),
  ko: () => arpeggio([392, 523, 659, 784, 659, 1047], 0.09, { gain: 0.07 }),
  hurt: () => tone(200, 0.5, { to: 40, type: "sawtooth", gain: 0.09 }),
};

function unlockAudio() {
  audio ??= window.AudioContext ? new AudioContext() : null;
  if (audio?.state === "suspended") audio.resume();
}
addEventListener("pointerdown", unlockAudio);
addEventListener("keydown", unlockAudio);

function showMute() { $("mute").textContent = muted ? "Sound off" : "Sound on"; }
$("mute").addEventListener("click", event => {
  muted = !muted;
  try { localStorage.setItem("bb-muted", muted ? "1" : "0"); } catch { /* storage blocked */ }
  showMute();
  event.currentTarget.blur();
});
showMute();

// ---------- canvas ----------
const views = {};
let cell = 24;

function sizeCanvas(id, cols, rows, unit) {
  const canvas = $(id);
  const ratio = window.devicePixelRatio || 1;
  canvas.style.width = `${cols * unit}px`;
  canvas.style.height = `${rows * unit}px`;
  canvas.width = Math.round(cols * unit * ratio);
  canvas.height = Math.round(rows * unit * ratio);
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  views[id] = { context, unit, width: cols * unit, height: rows * unit };
}

function resize() {
  const stage = $("stage");
  const narrow = innerWidth < 700;
  const height = stage.clientHeight - 56;
  // Width in board cells: board 10, side columns, and the rival at 40-60% scale.
  const width = (stage.clientWidth - 40) / (narrow ? 18.5 : 22);
  cell = Math.max(9, Math.floor(Math.min(height / 20, width)));
  sizeCanvas("board", 10, 20, cell);
  sizeCanvas("hold", 4.5, 3, cell * (narrow ? 0.62 : 0.8));
  sizeCanvas("next", 4.5, 13.5, cell * (narrow ? 0.46 : 0.6));
  sizeCanvas("rival", 10, 20, cell * (narrow ? 0.4 : 0.55));
  draw();
}

function block(context, x, y, size, value, alpha = 1) {
  const colors = THEMES[profile.theme] || THEMES.classic;
  context.globalAlpha = alpha;
  context.fillStyle = value === 8 ? "#6b7285" : colors[value - 1];
  context.fillRect(x + 0.5, y + 0.5, size - 1, size - 1);
  context.fillStyle = "rgba(255,255,255,.35)";
  context.fillRect(x + 1, y + 1, size - 2, Math.max(1, size * 0.14));
  context.fillStyle = "rgba(0,0,0,.28)";
  context.fillRect(x + 1, y + size - Math.max(1, size * 0.16) - 1, size - 2, Math.max(1, size * 0.16));
  context.globalAlpha = 1;
}

function grid(view, rows, start = 0) {
  const { context, unit, width, height } = view;
  context.clearRect(0, 0, width, height);
  context.strokeStyle = "rgba(255,255,255,.05)";
  context.lineWidth = 1;
  context.beginPath();
  for (let x = 1; x < 10; x += 1) { context.moveTo(x * unit, 0); context.lineTo(x * unit, height); }
  for (let y = 1; y < 20; y += 1) { context.moveTo(0, y * unit); context.lineTo(width, y * unit); }
  context.stroke();
  for (let y = start; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      if (row[x]) block(context, x * unit, (y - start) * unit, unit, row[x]);
    }
  }
}

function preview(view, types, step) {
  const { context, unit, width, height } = view;
  context.clearRect(0, 0, width, height);
  types.forEach((type, i) => {
    if (!type) return;
    const cells = SHAPES[type][0];
    const xs = cells.map(c => c[0]);
    const ys = cells.map(c => c[1]);
    const left = (4.5 - (Math.max(...xs) - Math.min(...xs) + 1)) / 2 - Math.min(...xs);
    const top = i * step + (step - (Math.max(...ys) - Math.min(...ys) + 1)) / 2 - Math.min(...ys);
    for (const [x, y] of cells) block(context, (left + x) * unit, (top + y) * unit, unit, TYPES.indexOf(type) + 1);
  });
}

function draw() {
  const { board, hold, next, rival } = views;
  if (!board) return;
  const game = match?.game;
  if (!game) {
    if (board.empty) return;
    board.empty = true;
    grid(board, []);
    grid(rival, []);
    preview(hold, [], 3);
    preview(next, [], 2.7);
    return;
  }

  // A new match and resize both replace the views. A hold can change
  // the queue without a lock, and the replay advances independently.
  const opponent = match.rival;
  const revision = opponent?.game?.revision ?? opponent?.board;
  if (rival.revision !== revision || rival.garbage !== opponent?.garbage) {
    grid(rival, opponent.cells());
    rival.revision = revision;
    rival.garbage = opponent.garbage;
  }
  if (hold.type !== game.holdType) {
    hold.type = game.holdType;
    preview(hold, [hold.type], 3);
  }
  if (next.revision !== game.revision || next.first !== game.queue[0] || next.length !== game.queue.length) {
    preview(next, game.queue.slice(0, 5), 2.7);
    next.revision = game.revision;
    next.first = game.queue[0];
    next.length = game.queue.length;
  }

  const { type, r, x, y } = game.active;
  if (board.revision === game.revision && board.flash === match.flash &&
      board.type === type && board.r === r && board.x === x && board.y === y) return;
  board.revision = game.revision;
  board.flash = match.flash;
  board.type = type;
  board.r = r;
  board.x = x;
  board.y = y;
  grid(board, game.board, HIDDEN);
  if (!game.over) {
    for (let i = 0; i < 2; i++) {
      const layer = i ? y : game.ghostY();
      for (const [cx, cy] of SHAPES[type][r]) {
        const py = layer + cy - HIDDEN;
        if (py >= 0) block(board.context, (x + cx) * board.unit, py * board.unit, board.unit, TYPES.indexOf(type) + 1, i ? 1 : 0.22);
      }
    }
  }
  if (match.flash > 0) {
    board.context.fillStyle = `rgba(255,255,255,${match.flash / 400})`;
    board.context.fillRect(0, 0, board.width, board.height);
  }
}

// ---------- match ----------
function toast(text) {
  const node = $("toast");
  node.textContent = text;
  node.classList.remove("show");
  void node.offsetWidth;
  node.classList.add("show");
}

function clock(ms) {
  const total = Math.max(0, ms) / 1000;
  return `${Math.floor(total / 60)}:${String(Math.floor(total % 60)).padStart(2, "0")}`;
}
const precise = ms => `${clock(ms)}.${String(Math.floor(ms % 1000)).padStart(3, "0")}`;

function start(options) {
  const seed = crypto.getRandomValues(new Uint32Array(2));
  const arena = options.mode === "arena";
  match = {
    ...options,
    id: Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join("-"),
    game: new Game({ seed: seed[0], ko: arena }),
    rival: !arena ? null : options.frames ? new GhostRival(options.frames) : new AiRival(options.rank, seed[1]),
    elapsed: 0, countdown: 1500, kos: 0, record: [], flash: 0, paused: false, done: false,
  };
  $("rival-name").textContent = !arena ? "" : options.frames ? `Ghost: ${options.rivalName}` : `Rival R${options.rank}`;
  $("rival").hidden = !arena;
  $("toast").textContent = "";
  releaseAll();
  close();
  resize();
  hud();
  toast("READY");
}

function playerEvents() {
  const { game, rival } = match;
  for (const event of game.drain()) {
    if (event.type === "drop") sfx.drop();
    else if (event.type === "hold") sfx.hold();
    else if (event.type === "attack") { rival?.receive(event.lines); sfx.attack(); }
    else if (event.type === "clear") {
      sfx.clear(event.lines);
      if (event.combo > 0) sfx.combo(event.combo);
      match.flash = 90;
      const name = event.spin ? `${event.spin === "mini" ? "MINI " : ""}T-SPIN ${["", "SINGLE", "DOUBLE", "TRIPLE"][event.lines]}`
        : ["", "SINGLE", "DOUBLE", "TRIPLE", "QUAD!"][event.lines];
      toast([event.b2b && "BACK-TO-BACK", name, event.combo > 0 && `${event.combo} COMBO`, event.perfect && "ALL CLEAR"].filter(Boolean).join("\n"));
    } else if (event.type === "lock" && rival && match.record.length < 800) {
      match.record.push([Math.round(match.elapsed), game.visibleString(), Math.min(30, event.attack)]);
    } else if (event.type === "ko") {
      sfx.hurt();
      toast("KNOCKED OUT");
    }
  }
}

function rivalEvents() {
  const { game, rival } = match;
  for (const event of rival.drain()) {
    if (event.type === "attack") game.receive(event.lines);
    else if (event.type === "ko") {
      match.kos += 1;
      sfx.ko();
      toast("K.O.!");
    }
  }
}

function hud() {
  const { game, mode, elapsed } = match;
  const arena = mode === "arena";
  const second = Math.floor((MATCH_MS - elapsed + 999) / 1000);
  if (!arena || match.second !== second) {
    $("clock").textContent = arena ? clock(MATCH_MS - elapsed + 999) : precise(elapsed);
    match.second = second;
  }
  $("clock").classList.toggle("low", arena && MATCH_MS - elapsed < 15000);
  const pending = game.pendingLines();
  if (match.pending !== pending) {
    $("incoming").style.height = Math.min(100, pending * 5) + "%";
    match.pending = pending;
  }
  if (match.hudRevision === game.revision && match.hudKos === match.kos && match.hudScore === game.score) return;
  match.hudRevision = game.revision;
  match.hudKos = match.kos;
  match.hudScore = game.score;
  $("score-line").textContent = arena ? `KO ${match.kos} : ${game.kosTaken}` : `${Math.max(0, 40 - game.lines)} lines left`;
  $("stats").innerHTML = `<dt>Score</dt><dd>${game.score}</dd><dt>Lines</dt><dd>${game.lines}</dd>` +
    `<dt>Sent</dt><dd>${game.sent}</dd><dt>Combo</dt><dd>${Math.max(0, game.combo)}</dd>`;
}

async function finish() {
  const done = match;
  done.done = true;
  releaseAll();
  const { game, mode } = done;
  const arena = mode === "arena";
  const completed = !arena && game.lines >= 40;
  const body = {
    matchId: done.id, mode, score: game.score, lines: game.lines,
    durationMs: Math.round(arena ? MATCH_MS : done.elapsed),
    ...(arena && {
      ghost: done.rival instanceof GhostRival, rival: done.rank,
      kos: Math.min(40, done.kos), kosTaken: Math.min(40, game.kosTaken),
      sent: Math.min(600, game.sent), received: Math.min(600, game.received), frames: done.record,
    }),
  };
  const won = arena ? done.kos > game.kosTaken || (done.kos === game.kosTaken && game.sent > game.received) : completed;
  if (won) sfx.ko();
  showResult(done, body, won, "Saving result...");
}

async function showResult(done, body, won, note) {
  const arena = done.mode === "arena";
  const render = (message, retry) => show(
    el("h2", {}, arena ? (won ? "Victory" : "Defeat") : won ? "Sprint clear" : "Topped out"),
    el("p", {}, arena
      ? `KOs ${done.kos} : ${done.game.kosTaken}. Lines sent ${done.game.sent}. Score ${done.game.score}.`
      : won ? `40 lines in ${precise(done.elapsed)}.` : `${done.game.lines} of 40 lines.`),
    el("p", {}, message),
    el("div", { className: "row" },
      retry && button("Retry save", () => showResult(done, body, won, "Saving result...")),
      button("Play again", () => start({ mode: done.mode, rank: done.rank, frames: done.frames, rivalName: done.rivalName }), "primary"),
      button("Menu", menu)),
  );
  render(note);
  try {
    const result = await api("api/match/finish", body);
    const rankedUp = result.profile.rank > profile.rank;
    setProfile(result.profile);
    if (rankedUp) chosenRank = null;
    if (match === done) {
      render(`+${result.coins} coins, ${result.energy >= 0 ? "+" : ""}${result.energy} energy, +${result.stars} stars.${rankedUp ? ` Rank ${result.profile.rank} rival unlocked!` : ""}`);
    }
  } catch (error) {
    if (match === done) render(`Not saved: ${error.message}`, true);
  }
}

let last = performance.now();
function frame(now) {
  const dt = Math.max(0, Math.min(100, now - last));
  last = now;
  if (match && !match.paused && !match.done) {
    if (match.countdown > 0) {
      match.countdown -= dt;
      if (match.countdown <= 0) toast("GO!");
    } else {
      const { game, rival, mode } = match;
      match.elapsed += dt;
      match.flash = Math.max(0, match.flash - dt);
      game.gravityMs = Math.max(150, 800 - match.elapsed / 250);
      repeatKeys(dt);
      game.update(dt);
      playerEvents();
      if (rival) {
        rival.update(dt);
        rivalEvents();
      }
      hud();
      if (mode === "arena" ? match.elapsed >= MATCH_MS : game.over || game.lines >= 40) finish();
    }
  }
  draw();
  requestAnimationFrame(frame);
}

// ---------- input ----------
const DAS = 140;
const ARR = 30;
const held = new Map();

const live = () => match && !match.paused && !match.done && match.countdown <= 0;

function perform(act) {
  if (!live()) return;
  const { game } = match;
  if (act === "left" || act === "right") { if (game.move(act === "left" ? -1 : 1)) sfx.move(); }
  else if (act === "soft") game.softDrop();
  else if (act === "cw" || act === "ccw") { if (game.rotate(act === "cw" ? 1 : -1)) sfx.rotate(); }
  else if (act === "hard") game.hardDrop();
  else if (act === "hold") game.hold();
  playerEvents();
}

function press(source, act) {
  if (act === "left" || act === "right") {
    for (const [key, value] of held) if (value.act === "left" || value.act === "right") held.delete(key);
  }
  if (["left", "right", "soft"].includes(act)) held.set(source, { act, wait: act === "soft" ? 35 : DAS });
  perform(act);
}
const release = source => held.delete(source);
function releaseAll() { held.clear(); }

function repeatKeys(dt) {
  for (const state of held.values()) {
    state.wait -= dt;
    while (state.wait <= 0) {
      perform(state.act);
      state.wait += state.act === "soft" ? 35 : ARR;
    }
  }
}

const KEYS = {
  ArrowLeft: "left", ArrowRight: "right", ArrowDown: "soft", ArrowUp: "cw", KeyX: "cw", KeyZ: "ccw",
  Space: "hard", KeyC: "hold", ShiftLeft: "hold", ShiftRight: "hold",
};
addEventListener("keydown", event => {
  if (event.code === "Escape" || event.code === "KeyP") {
    if (!event.repeat) togglePause();
    return;
  }
  const act = KEYS[event.code];
  if (!act || !live()) return;
  event.preventDefault();
  if (!event.repeat) press(event.code, act);
});
addEventListener("keyup", event => release(event.code));

for (const node of document.querySelectorAll("#touch button")) {
  node.addEventListener("pointerdown", event => {
    event.preventDefault();
    node.setPointerCapture(event.pointerId);
    press(event.pointerId, node.dataset.act);
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    node.addEventListener(name, event => release(event.pointerId));
  }
  node.addEventListener("contextmenu", event => event.preventDefault());
}

// ---------- menus ----------
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== false && child != null && child !== ""));
  return node;
}

function button(label, action, className = "") {
  const node = el("button", { type: "button", className }, label);
  node.addEventListener("click", action);
  return node;
}

function show(...children) {
  $("panel").replaceChildren(...children.filter(Boolean));
  $("overlay").hidden = false;
  $("panel").querySelector("button.primary, button")?.focus();
}

function close() {
  $("overlay").hidden = true;
  document.activeElement?.blur();
}

function togglePause() {
  if (!match || match.done) return;
  if (match.paused) {
    match.paused = false;
    close();
    return;
  }
  match.paused = true;
  releaseAll();
  show(el("h2", {}, "Paused"), el("div", { className: "row" },
    button("Resume", togglePause, "primary"),
    button("Quit match", menu, "danger")));
}
$("pause").addEventListener("click", () => (match && !match.done ? togglePause() : menu()));
document.addEventListener("visibilitychange", () => {
  if (document.hidden && match && !match.paused) togglePause();
});

function menu(note = "") {
  match = null;
  releaseAll();
  const rank = Math.min(chosenRank ?? profile.rank, profile.rank);
  const choose = next => { chosenRank = Math.max(1, Math.min(profile.rank, next)); menu(); };
  show(
    el("h2", {}, "Stack Arena"),
    el("p", {}, typeof note === "string" && note ? note : "Arrows move, Up/X and Z rotate, Space drops, C holds. Clear lines to bury your rival."),
    el("h3", {}, "2-Min Arena Battle"),
    el("div", { className: "row" },
      button("-", () => choose(rank - 1)), el("b", {}, `Rival rank ${rank} of 20`), button("+", () => choose(rank + 1)),
      button("Fight!", () => start({ mode: "arena", rank }), "primary")),
    el("p", {}, profile.energy > 0 ? "Costs 1 energy. KOs give energy back." : "No energy: half coins and no stars until refilled."),
    el("div", { className: "row" },
      button("Sprint 40L", () => start({ mode: "sprint" })),
      button("Friends Leaderboard", leaderboard),
      button("Shop", shopPanel),
      button("Reset save", resetPanel, "danger")),
  );
  draw();
}

async function leaderboard() {
  show(el("h2", {}, "Friends Leaderboard"), el("p", {}, "Loading..."), button("Back", () => menu()));
  try {
    const { entries } = await api("api/friends/leaderboard");
    const table = el("table", {}, el("tr", {}, ...["Player", "Rank", "KOs", "Sprint", ""].map(h => el("th", {}, h))),
      ...entries.map(entry => el("tr", { className: entry.self ? "self" : "" },
        el("td", {}, entry.name), el("td", {}, String(entry.rank)), el("td", {}, String(entry.kos)),
        el("td", {}, entry.bestSprintMs ? precise(entry.bestSprintMs) : "-"),
        el("td", {}, entry.hasGhost && button(entry.self ? "Race yourself" : "Race ghost", () => race(entry))))));
    show(el("h2", {}, "Friends Leaderboard"), table,
      entries.length < 2 && el("p", {}, "Friends appear here after they play."),
      button("Back", () => menu(), "primary"));
  } catch (error) {
    menu(error.message);
  }
}

async function race(entry) {
  try {
    const ghost = await api(`api/friends/ghost?playerId=${encodeURIComponent(entry.playerId)}`);
    start({ mode: "arena", rank: profile.rank, frames: ghost.frames, rivalName: ghost.name });
  } catch (error) {
    menu(error.message);
  }
}

function shopPanel(note = "") {
  const rows = ["energy_refill", "ticket_pack", "theme_classic", "theme_neon", "theme_candy", "theme_mono"].map(id => {
    const item = shop[id] || {};
    const theme = id.startsWith("theme_") ? id.slice(6) : null;
    const owned = theme && profile.themes.includes(theme);
    const label = theme && profile.theme === theme ? "Equipped" : owned ? "Equip" : `${item.cost} ${item.currency}`;
    const node = button(label, async () => {
      try {
        setProfile((await api("api/shop/buy", { itemId: id })).profile);
        shopPanel("Done.");
      } catch (error) {
        shopPanel(error.message.replaceAll("_", " ").toLowerCase());
      }
    });
    node.disabled = label === "Equipped";
    return el("div", { className: "row" }, el("span", {}, ITEMS[id]), node);
  });
  show(el("h2", {}, "Shop"), el("p", {}, typeof note === "string" && note ? note : "Earn coins by playing. Nothing here costs real money."),
    ...rows, button("Back", () => menu(), "primary"));
}

function resetPanel() {
  show(el("h2", {}, "Reset save"),
    el("p", {}, "This erases your coins, rank, records and ghost replay. It cannot be undone."),
    el("div", { className: "row" },
      button("Keep my save", () => menu(), "primary"),
      button("Erase everything", async () => {
        try {
          await api("api/reset", { confirm: "RESET" });
          chosenRank = null;
          await refresh();
          menu("Save erased.");
        } catch (error) {
          menu(error.message);
        }
      }, "danger")));
}

let readyNotified = false;
function notifyHubReady() {
  if (readyNotified || window.parent === window) return;
  const m = location.hostname.match(/^[^.]+\.play\.(.+)$/);
  if (!m) return;
  readyNotified = true;
  const hubOrigin = `${location.protocol}//${m[1]}${location.port ? ":" + location.port : ""}`;
  try { window.parent.postMessage({ type: "fa:ready", slug: location.hostname.split(".")[0] }, hubOrigin); } catch {}
}

addEventListener("resize", resize);
resize();
requestAnimationFrame(frame);
menu();
refresh()
  .then(() => { resize(); menu(); })
  .catch(error => menu(error.message))
  .finally(() => requestAnimationFrame(notifyHubReady));
