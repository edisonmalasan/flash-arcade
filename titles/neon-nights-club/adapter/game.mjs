// Server-authoritative club rules. The browser only sends intents; every coin,
// cooldown and placement is decided here against the persisted Game Save.

export const GRID = 12;
export const MAX_COINS = 100_000_000;
export const MAX_LEVEL = 3;
export const DROP_MS = 20_000;
export const GUEST_SET_TIP = 30;
export const GUEST_SET_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export const CATALOG = {
  dancefloor: { name: "Dancefloor Tile", cost: 20, appeal: 2, max: 64, blurb: "Lights up on the beat. Guests dance here." },
  speaker: { name: "Neon Speaker", cost: 120, appeal: 6, max: 8, blurb: "Louder room, faster tips." },
  bar: { name: "Cocktail Bar", cost: 250, appeal: 10, max: 4, blurb: "Each level adds 2 coins per tip." },
  booth: { name: "VIP Lounge Booth", cost: 300, appeal: 12, max: 6, blurb: "Plush seats for big spenders." },
  laser: { name: "Laser Rig", cost: 200, appeal: 8, max: 6, blurb: "Sweeping beams over the floor." },
  bouncer: { name: "Bouncer", cost: 180, appeal: 4, max: 3, blurb: "Each level adds 2 coins per tip." },
  dj: { name: "DJ Booth", cost: 400, appeal: 8, max: 1, blurb: "The heart of the room.", fixed: true },
};

export const GENRES = {
  synthwave: { name: "Synthwave", bpm: 100, favors: "laser" },
  deephouse: { name: "Deep House", bpm: 122, favors: "booth" },
  nudisco: { name: "Nu-Disco", bpm: 116, favors: "dancefloor" },
  electrofunk: { name: "Electro Funk", bpm: 108, favors: "speaker" },
};

export class GameError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function freshClub(now) {
  const layout = [];
  let nextId = 1;
  const add = (type, x, y) => layout.push({ id: nextId++, type, x, y, level: 1 });
  add("dj", 5, 0);
  add("speaker", 3, 0);
  add("speaker", 8, 0);
  add("bar", 0, 4);
  for (let y = 3; y < 7; y++) for (let x = 4; x < 8; x++) add("dancefloor", x, y);
  return {
    coins: 600, vip_passes: 3, xp: 0, totalGuests: 0, hype: 35, tips: 45,
    genre: "synthwave", tracksUnlocked: Object.keys(GENRES),
    tickAt: now, dropUntil: 0, nextId, layout,
  };
}

const XP_SCALE = 40;
export const levelFor = (xp) => 1 + Math.floor(Math.sqrt(xp / XP_SCALE));
export const levelFloor = (level) => XP_SCALE * (level - 1) ** 2;

export function stats(club) {
  const favored = GENRES[club.genre].favors;
  let appeal = 0;
  let service = 0;
  for (const item of club.layout) {
    appeal += CATALOG[item.type].appeal * item.level * (item.type === favored ? 1.5 : 1);
    if (item.type === "bar" || item.type === "bouncer") service += item.level;
  }
  appeal = Math.round(appeal);
  const level = levelFor(club.xp);
  return {
    appeal,
    level,
    tipValue: 7 + level + 2 * service,
    tipRate: appeal / 25, // coins per second waiting on the floor
    tipCap: 60 + appeal * 2,
    hypeRate: 1 + appeal / 100, // meter points per second
    crowd: Math.min(28, 6 + Math.floor(appeal / 8)),
  };
}

/** Accrue tips and hype for the time since the last visit. */
export function settle(club, now) {
  const { tipRate, tipCap, hypeRate } = stats(club);
  const seconds = Math.min(3600, Math.max(0, (now - club.tickAt) / 1000));
  const dropSeconds = Math.min(seconds, Math.max(0, (Math.min(now, club.dropUntil) - club.tickAt) / 1000));
  club.tips = Math.min(tipCap, club.tips + tipRate * (seconds + 2 * dropSeconds));
  club.hype = Math.min(100, club.hype + hypeRate * seconds);
  club.tickAt = now;
}

export function view(club, now) {
  const { coins, vip_passes, xp, totalGuests, genre, tracksUnlocked, hype, tips, layout } = club;
  return {
    coins, vip_passes, xp, totalGuests, genre, tracksUnlocked, hype, tips, layout,
    dropMs: Math.max(0, club.dropUntil - now),
    ...stats(club),
  };
}

function tileFree(club, x, y) {
  if (![x, y].every((n) => Number.isInteger(n) && n >= 0 && n < GRID)) {
    throw new GameError(400, "OUT_OF_BOUNDS", "That spot is outside the club floor.");
  }
  if (club.layout.some((item) => item.x === x && item.y === y)) {
    throw new GameError(409, "TILE_OCCUPIED", "Something is already on that tile.");
  }
}

function findItem(club, id) {
  const item = club.layout.find((entry) => entry.id === id);
  if (!item) throw new GameError(404, "ITEM_NOT_FOUND", "That item is not in your club.");
  return item;
}

function spend(club, cost) {
  if (club.coins < cost) throw new GameError(409, "NOT_ENOUGH_COINS", `You need ${cost} coins for that.`);
  club.coins -= cost;
}

/** Buy `{type,x,y}`, move `{id,x,y}` or upgrade `{id,upgrade:true}`. */
export function place(club, body) {
  if (body.id !== undefined) {
    const item = findItem(club, body.id);
    if (body.upgrade === true) {
      if (item.level >= MAX_LEVEL) throw new GameError(409, "MAX_LEVEL", "Already fully upgraded.");
      spend(club, CATALOG[item.type].cost * item.level);
      item.level += 1;
      return;
    }
    tileFree(club, body.x, body.y);
    item.x = body.x;
    item.y = body.y;
    return;
  }
  if (!Object.hasOwn(CATALOG, body.type) || CATALOG[body.type].fixed) {
    throw new GameError(400, "UNKNOWN_ITEM", "That item is not for sale.");
  }
  const spec = CATALOG[body.type];
  tileFree(club, body.x, body.y);
  if (club.layout.filter((item) => item.type === body.type).length >= spec.max) {
    throw new GameError(409, "ITEM_LIMIT", `The club only fits ${spec.max} of those.`);
  }
  spend(club, spec.cost);
  club.layout.push({ id: club.nextId++, type: body.type, x: body.x, y: body.y, level: 1 });
}

/** Sell an item for half of everything spent on it. */
export function remove(club, body) {
  const item = findItem(club, body.id);
  if (CATALOG[item.type].fixed) throw new GameError(409, "ITEM_FIXED", "The DJ Booth can be moved but not sold.");
  let spent = CATALOG[item.type].cost;
  for (let level = 1; level < item.level; level++) spent += CATALOG[item.type].cost * level;
  club.coins = Math.min(MAX_COINS, club.coins + Math.floor(spent / 2));
  club.layout.splice(club.layout.indexOf(item), 1);
}

export function collect(club, now) {
  const { tipValue } = stats(club);
  const amount = Math.min(Math.floor(club.tips), tipValue * (club.dropUntil > now ? 2 : 1));
  if (amount < 1) throw new GameError(409, "NO_TIPS", "No tips waiting yet.");
  club.tips -= amount;
  club.coins = Math.min(MAX_COINS, club.coins + amount);
  club.xp += 2;
  club.totalGuests += 1;
  return amount;
}

/** DJ deck: switch `{genre}`, trigger `{drop:true}` or charge with `{vipPass:true}`. */
export function deck(club, body, now) {
  if (body.drop === true) {
    if (club.dropUntil > now) throw new GameError(409, "DROP_ACTIVE", "A Hype Drop is already playing.");
    if (club.hype < 100) throw new GameError(409, "HYPE_LOW", "The room is not hyped enough yet.");
    club.hype = 0;
    club.dropUntil = now + DROP_MS;
    club.xp += 10;
  } else if (body.vipPass === true) {
    if (club.vip_passes < 1) throw new GameError(409, "NO_VIP_PASSES", "You are out of VIP passes.");
    if (club.hype >= 100) throw new GameError(409, "HYPE_FULL", "The hype meter is already full.");
    club.vip_passes -= 1;
    club.hype = 100;
  } else if (Object.hasOwn(GENRES, body.genre)) {
    club.genre = body.genre;
  } else {
    throw new GameError(400, "UNKNOWN_GENRE", "Pick one of the four club tracks.");
  }
}
