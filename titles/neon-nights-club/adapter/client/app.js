import { createAudio } from "./audio.js";
import { createScene, tileAt, HEIGHT, WIDTH } from "./scene.js";

const $ = (id) => document.getElementById(id);
const MAX_COIN_BUBBLES = 8;
const MUTE_KEY = "neon-nights-muted";

const canvas = $("stage");
const scene = createScene(canvas);
let muted = localStorage.getItem(MUTE_KEY) === "1";
const audio = createAudio(muted);

let catalog = {};
let genres = {};
let club = null; // my club, as last confirmed by the server
let clubAt = 0;
let visit = null; // { id, name, club }
let friends = [];
let mode = "play"; // play | build | move | upgrade | sell
let buildType = null;
let selected = null; // item being moved
let hover = null;
let pendingCoins = 0;

function say(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

// ---- server ----

async function request(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (response.status === 401 || response.status === 403) {
    const error = await response.json().catch(() => ({}));
    if (error.code !== "NOT_A_FRIEND") throw new Error("Your session ended. Relaunch from Flash Arcade.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message ?? "The club is unreachable. Try again.");
  return data;
}

// One request at a time keeps replies in order, so an older balance never wins.
let queue = Promise.resolve();
function send(path, body) {
  const result = queue.then(async () => {
    const data = await request(path, body);
    // A GET visit carries the Friend's club; every other `club` is my own.
    if (data.tip || (data.club && !path.endsWith("/visit"))) apply(data.club);
    return data;
  });
  queue = result.catch(() => {});
  return result;
}

const attempt = (path, body, success) => send(path, body).then(
  (data) => {
    if (success) say(typeof success === "function" ? success(data) : success);
    return data;
  },
  (error) => say(error.message, true),
);

function apply(next) {
  club = next;
  clubAt = performance.now();
  if (!visit) scene.setClub(club);
  renderHud();
}

// ---- local estimate between server syncs ----

function live() {
  const seconds = (performance.now() - clubAt) / 1000;
  const dropLeft = Math.max(0, club.dropMs / 1000 - seconds);
  const dropSeconds = Math.min(seconds, club.dropMs / 1000);
  return {
    tips: Math.min(club.tipCap, club.tips + club.tipRate * (seconds + 2 * dropSeconds)),
    hype: Math.min(100, club.hype + club.hypeRate * seconds),
    dropping: dropLeft > 0,
  };
}

// ---- rendering of the DOM panels ----

function renderHud() {
  $("coins").textContent = club.coins.toLocaleString();
  $("passes").textContent = club.vip_passes.toLocaleString();
  $("level").textContent = club.level;
  $("crowd").textContent = club.crowd;
  $("guests").textContent = club.totalGuests.toLocaleString();
  const shown = visit ? visit.club : club;
  for (const button of $("genres").children) {
    button.setAttribute("aria-pressed", String(button.dataset.genre === shown.genre));
    button.disabled = Boolean(visit);
  }
  const genre = genres[shown.genre];
  audio.setTrack(shown.genre, genre.bpm);
  $("bpm").textContent = `${genre.bpm} BPM · loves ${catalog[genre.favors].name}s`;
  for (const button of $("catalog").children) {
    const spec = catalog[button.dataset.type];
    const owned = club.layout.filter((item) => item.type === button.dataset.type).length;
    button.querySelector("b").textContent = `${spec.cost} coins · ${owned}/${spec.max}`;
    button.disabled = owned >= spec.max;
    button.setAttribute("aria-pressed", String(mode === "build" && buildType === button.dataset.type));
  }
}

function setMode(next, type = null) {
  mode = next;
  buildType = type;
  selected = null;
  for (const button of document.querySelectorAll("[data-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  if (club) renderHud();
  say({
    play: "Click gold coins to collect tips.",
    build: `Click an empty tile to place a ${catalog[type]?.name}. Press Escape to stop.`,
    move: "Click an item, then an empty tile.",
    upgrade: "Click an item to upgrade it (up to two stars).",
    sell: "Click an item to sell it for half price.",
  }[mode]);
}

function renderFriends() {
  const list = $("friends");
  list.replaceChildren();
  if (!friends.length) {
    const empty = document.createElement("li");
    empty.textContent = "No Friends yet. Add them in Flash Arcade, then relaunch to visit their clubs.";
    list.append(empty);
    return;
  }
  for (const friend of friends) {
    const row = document.createElement("li");
    if (friend.hasClub) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `Visit ${friend.name} · level ${friend.level}`;
      button.addEventListener("click", () => openVisit(friend.id));
      row.append(button);
    } else {
      row.textContent = "A Friend who has not opened a club yet.";
    }
    list.append(row);
  }
}

function openVisit(id) {
  attempt(`/api/friends/${encodeURIComponent(id)}/visit`, undefined).then((data) => {
    if (!data) return;
    visit = { id, ...data };
    setMode("play");
    scene.clearCrowd();
    scene.setClub(visit.club);
    $("visitbar").hidden = false;
    $("build").hidden = true;
    $("visit-name").textContent = `${visit.name}’s club`;
    const ready = friends.find((friend) => friend.id === id)?.guestSetReady;
    $("guest-set").disabled = !ready;
    renderHud();
    say(ready ? "Look around, then drop a guest set for a tip." : "You already played a guest set here today.");
  });
}

function goHome() {
  visit = null;
  $("visitbar").hidden = true;
  $("build").hidden = false;
  scene.clearCrowd();
  scene.setClub(club);
  renderHud();
  say("Back home. Click gold coins to collect tips.");
}

// ---- actions ----

function collect(point) {
  const coin = scene.takeCoin(point, audio.beat());
  if (!coin) return false;
  pendingCoins += 1;
  send("/api/collect", {}).then(
    (data) => scene.float(coin.x, coin.y, `+${data.collected}`),
    (error) => say(error.message, true),
  ).finally(() => (pendingCoins -= 1));
  return true;
}

const itemAt = (tile) => {
  // A tall item drawn over a dance tile still belongs to its own tile.
  return club.layout.find((item) => item.x === tile.x && item.y === tile.y);
};

function useTool(tile) {
  const item = itemAt(tile);
  if (mode === "build") {
    attempt("/api/item/place", { type: buildType, ...tile }, `${catalog[buildType].name} installed.`);
  } else if (mode === "move") {
    if (selected && !item) {
      attempt("/api/item/place", { id: selected.id, ...tile }, "Moved.");
      selected = null;
    } else if (item) {
      selected = item;
      say(`Moving ${catalog[item.type].name}. Click an empty tile.`);
    }
  } else if (item && mode === "upgrade") {
    attempt("/api/item/place", { id: item.id, upgrade: true }, `${catalog[item.type].name} upgraded.`);
  } else if (item && mode === "sell") {
    attempt("/api/item/remove", { id: item.id }, `${catalog[item.type].name} sold.`);
  } else if (item) {
    const price = item.level < 3 ? `Upgrade: ${catalog[item.type].cost * item.level} coins.` : "Fully upgraded.";
    say(`${catalog[item.type].name}, level ${item.level}. ${price}`);
  }
}

const pointer = (event) => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * WIDTH,
    y: ((event.clientY - rect.top) / rect.height) * HEIGHT,
  };
};

canvas.addEventListener("pointermove", (event) => {
  const point = pointer(event);
  hover = tileAt(point.x, point.y);
});
canvas.addEventListener("pointerleave", () => (hover = null));
canvas.addEventListener("click", (event) => {
  if (!club || visit) return;
  const point = pointer(event);
  if (collect(point)) return;
  const tile = tileAt(point.x, point.y);
  if (tile) useTool(tile);
});

document.addEventListener("keydown", (event) => {
  if (!club || event.repeat || event.ctrlKey || event.metaKey) return;
  if (event.key === "Escape") setMode("play");
  else if (event.key.toLowerCase() === "c" && !visit) collect(null);
});
document.addEventListener("pointerdown", () => audio.start());
document.addEventListener("keydown", () => audio.start());

for (const button of document.querySelectorAll("[data-mode]")) {
  button.addEventListener("click", () => setMode(button.dataset.mode));
}

$("drop").addEventListener("click", () => attempt("/api/dj/select", { drop: true }, "Hype Drop! Tips are doubled."));
$("vip").addEventListener("click", () => attempt("/api/dj/select", { vipPass: true }, "A VIP walked in. Hype is maxed."));
$("go-home").addEventListener("click", goHome);
$("guest-set").addEventListener("click", () => {
  $("guest-set").disabled = true;
  const { id } = visit;
  attempt(`/api/friends/${encodeURIComponent(id)}/visit`, {}, (data) => {
    scene.float(WIDTH / 2, HEIGHT / 2, `+${data.tip}`);
    const friend = friends.find((entry) => entry.id === id);
    if (friend) friend.guestSetReady = false;
    return `Your guest set earned ${data.tip} coins.`;
  });
});

function renderMute() {
  $("mute").textContent = muted ? "Sound off" : "Sound on";
  $("mute").setAttribute("aria-pressed", String(muted));
}
$("mute").addEventListener("click", () => {
  muted = !muted;
  localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  audio.setMuted(muted);
  renderMute();
});

$("reset").addEventListener("click", () => {
  $("reset-dialog").returnValue = "";
  $("reset-dialog").showModal();
});
$("reset-dialog").addEventListener("close", () => {
  if ($("reset-dialog").returnValue !== "reset") return;
  if (visit) goHome();
  setMode("play");
  scene.clearCrowd();
  attempt("/api/reset", { confirm: "RESET" }, "Your club has been reset.");
});

// ---- boot and frame loop ----

let lastFrame = performance.now();
function frame(time) {
  const dt = Math.min(0.1, Math.max(0, (time - lastFrame) / 1000));
  lastFrame = time;
  const beat = audio.beat();
  const state = live();
  const { tips, hype } = state;
  const dropping = !visit && state.dropping;
  audio.setDrop(dropping);

  const bubble = club.tipValue * (dropping ? 2 : 1);
  scene.setCoins(visit ? 0 : Math.max(0, Math.min(MAX_COIN_BUBBLES, Math.floor(tips / bubble)) - pendingCoins));

  let preview;
  if (hover && !visit && mode !== "play") {
    const item = itemAt(hover);
    preview = { ok: mode === "build" ? !item : mode === "move" ? Boolean(selected) !== Boolean(item) : Boolean(item) };
  }
  scene.draw({ dt, beat, hover: visit ? null : hover, preview, selected, dropping });

  const value = Math.floor(hype);
  const label = dropping ? "DROP!" : value + "%";
  if ($("hype").value !== value) $("hype").value = value;
  if ($("hype-text").textContent !== label) $("hype-text").textContent = label;
  const disableDrop = Boolean(visit) || dropping || hype < 100;
  const disableVip = Boolean(visit) || hype >= 100 || club.vip_passes < 1;
  if ($("drop").disabled !== disableDrop) $("drop").disabled = disableDrop;
  if ($("vip").disabled !== disableVip) $("vip").disabled = disableVip;
  const lights = $("beats").children;
  const active = Math.floor(beat) % 4;
  for (let i = 0; i < lights.length; i++) lights[i].classList.toggle("on", i === active);
  requestAnimationFrame(frame);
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

async function boot() {
  renderMute();
  const data = await request("/api/club");
  ({ catalog, genres } = data);
  $("who").textContent = `${data.player.name}’s club`;

  for (const [type, spec] of Object.entries(catalog)) {
    if (spec.fixed) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.type = type;
    const name = document.createElement("span");
    name.textContent = spec.name;
    const price = document.createElement("b");
    const blurb = document.createElement("small");
    blurb.textContent = spec.blurb;
    button.append(name, price, blurb);
    button.addEventListener("click", () => setMode("build", type));
    $("catalog").append(button);
  }
  for (const [key, genre] of Object.entries(genres)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.genre = key;
    button.textContent = genre.name;
    button.addEventListener("click", () =>
      attempt("/api/dj/select", { genre: key }, `Now playing ${genre.name}.`));
    $("genres").append(button);
  }

  apply(data.club);
  friends = (await request("/api/friends")).friends;
  renderFriends();
  requestAnimationFrame((time) => {
    frame(time);
    notifyHubReady();
  });
  // Resync so hype, tips and Admin Grants stay honest.
  setInterval(() => {
    if (!document.hidden) send("/api/club").catch((error) => say(error.message, true));
  }, 10_000);
}

boot().catch((error) => {
  say(error.message, true);
  requestAnimationFrame(notifyHubReady);
});
