// Isometric Canvas 2D renderer and clubber simulation. All artwork is procedural.

export const WIDTH = 1100;
export const HEIGHT = 680;
const GRID = 12;
const HALF_W = 36;
const HALF_H = 18;
const ORIGIN_X = WIDTH / 2;
const ORIGIN_Y = 188;
const WALL = 138;

/** Screen position of a (fractional) tile coordinate. */
const iso = (x, y, z = 0) => [ORIGIN_X + (x - y) * HALF_W, ORIGIN_Y + (x + y) * HALF_H - z];

export function tileAt(px, py) {
  const dx = (px - ORIGIN_X) / HALF_W;
  const dy = (py - ORIGIN_Y) / HALF_H;
  const x = Math.floor((dx + dy) / 2);
  const y = Math.floor((dy - dx) / 2);
  return x >= 0 && y >= 0 && x < GRID && y < GRID ? { x, y } : null;
}

const SHIRTS = ["#ff5c8a", "#4fd1c5", "#ffb13b", "#a78bfa", "#f4f1ea", "#e4572e", "#76c893"];
const HAIR = ["#1d1412", "#6b3f23", "#d9a441", "#b8336a", "#2e294e"];
const SKIN = ["#f1c7a3", "#c98e62", "#8d5a3b", "#e0ac7e"];
const DANCE = ["#ff3d9a", "#ffb13b", "#8b5cf6", "#2dd4bf"];
const MOODS = ["♪", "♥", "★", "🍸", "♫"];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

export function createScene(canvas) {
  let ctx = canvas.getContext("2d");

  // Keep all drawing in scene coordinates, even for small cached sprites.
  function layer(width, height, paint, x = 0, y = 0) {
    const buffer = document.createElement("canvas");
    buffer.width = width;
    buffer.height = height;
    const target = ctx;
    ctx = buffer.getContext("2d");
    ctx.translate(-x, -y);
    paint();
    ctx = target;
    return buffer;
  }
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let layout = [];
  let crowd = 0;
  let clubbers = [];
  let floaters = [];
  let floor = [];
  let objects = [];
  let stars;
  const occupied = new Uint8Array(GRID * GRID);
  const ordered = [];

  function path(points, fill, stroke, lineWidth = 1) {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  const diamond = (x, y, inset = 0, z = 0) => [
    iso(x + inset, y + inset, z), iso(x + 1 - inset, y + inset, z),
    iso(x + 1 - inset, y + 1 - inset, z), iso(x + inset, y + 1 - inset, z),
  ];

  /** Box in tile units with a top, a left face and a right face. */
  function box(x, y, w, d, z, h, top, left, right) {
    const a = iso(x, y + d, z);
    const b = iso(x + w, y + d, z);
    const c = iso(x + w, y, z);
    const up = ([px, py]) => [px, py - h];
    path([a, b, up(b), up(a)], left);
    path([b, c, up(c), up(b)], right);
    path([up(iso(x, y, z)), up(c), up(b), up(a)], top);
  }

  function disc(x, y, rx, ry, fill) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  function paintGlow(x, y, radius, color) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, color);
    gradient.addColorStop(1, "transparent");
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  const pink = layer(72, 72, () => paintGlow(36, 36, 36, "#ff3d9a99"));
  const amber = layer(72, 72, () => paintGlow(36, 36, 36, "#ffb13b88"));
  function glow(x, y, radius, sprite) {
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  }

  function room() {
    const back = ctx.createLinearGradient(0, 0, 0, HEIGHT);
    back.addColorStop(0, "#1c1220");
    back.addColorStop(1, "#0c0a0f");
    ctx.fillStyle = back;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);

    const up = ([x, y], h) => [x, y - h];
    const top = iso(0, 0);
    const left = iso(0, GRID);
    const right = iso(GRID, 0);
    const bottom = iso(GRID, GRID);
    path([left, top, up(top, WALL), up(left, WALL)], "#2a1b2c");
    path([top, right, up(right, WALL), up(top, WALL)], "#35212f");
    // Wall slats
    ctx.strokeStyle = "#ffffff0a";
    ctx.lineWidth = 2;
    for (let i = 1; i < GRID; i++) {
      for (const [x, y] of [iso(i, 0), iso(0, i)]) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y - WALL);
        ctx.stroke();
      }
    }
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#ff3d9a";
    ctx.shadowColor = "#ff3d9a";
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.moveTo(...up(left, WALL - 6));
    ctx.lineTo(...up(top, WALL - 6));
    ctx.lineTo(...up(right, WALL - 6));
    ctx.stroke();

    // Neon sign, skewed onto the left wall
    ctx.save();
    ctx.translate(...up(iso(0, 9.6), 62));
    ctx.transform(1, -HALF_H / HALF_W, 0, 1, 0, 0);
    ctx.font = "700 40px Bahnschrift, 'Arial Narrow', sans-serif";
    ctx.shadowColor = "#ff8a2b";
    ctx.fillStyle = "#ffd9a0";
    ctx.fillText("NEON NIGHTS", 0, 0);
    ctx.restore();
    ctx.shadowBlur = 0;

    // Floor slab
    path([left, bottom, [bottom[0], bottom[1] + 16], [left[0], left[1] + 16]], "#1a141d");
    path([bottom, right, [right[0], right[1] + 16], [bottom[0], bottom[1] + 16]], "#120e15");
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        path(diamond(x, y), (x + y) % 2 ? "#241d28" : "#2a222e", "#00000055");
      }
    }
  }

  function equalizer(beat, pulse) {
    // Equalizer on the right wall
    ctx.save();
    ctx.translate(ORIGIN_X + 7.2 * HALF_W, ORIGIN_Y + 7.2 * HALF_H - 30);
    ctx.transform(1, HALF_H / HALF_W, 0, 1, 0, 0);
    for (let i = 0; i < 13; i++) {
      const height = 14 + Math.abs(Math.sin(i * 1.7 + Math.floor(beat * 2))) * 46 * (0.5 + pulse / 2);
      ctx.fillStyle = DANCE[i % DANCE.length];
      ctx.fillRect(i * 12, -height, 8, height);
    }
    ctx.restore();
  }

  // Build the tile geometry once per layout, including the larger upgrade halo.
  function tilePath(item, inset) {
    const shape = new Path2D();
    for (const [x, y] of diamond(item.x, item.y, inset)) shape.lineTo(x, y);
    shape.closePath();
    return shape;
  }

  function danceTile(item, beat, pulse, dropping) {
    const speed = dropping && !calm ? 2 : 1;
    const color = DANCE[(item.x + item.y * 2 + Math.floor(beat * speed)) % DANCE.length];
    const light = 0.35 + 0.45 * (calm ? 0.5 : pulse) + 0.06 * item.level;
    // A flat halo instead of shadowBlur, which is too slow with 64 tiles.
    ctx.globalAlpha = light * 0.25;
    ctx.fillStyle = color;
    ctx.fill(item.halo);
    ctx.globalAlpha = light;
    ctx.fill(item.tile);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#ffffff55";
    ctx.lineWidth = 1;
    ctx.stroke(item.tile);
  }

  const furniture = {
    speaker({ x, y }) {
      box(x + 0.2, y + 0.2, 0.6, 0.6, 0, 62, "#3a333f", "#221d27", "#17131b");
    },
    cones({ x, y }, pulse) {
      for (const [z, r] of [[18, 10], [45, 6]]) {
        const [px, py] = iso(x + 0.5, y + 0.8, z);
        disc(px, py, r + pulse * 2, r + pulse * 2, "#0b090d");
        disc(px, py, r * 0.45 + pulse * 2, r * 0.45 + pulse * 2, "#ffb13b");
      }
    },
    bartender({ x, y }, beat) {
      const [bx, by] = iso(x + 0.35, y + 0.3, 30);
      person(bx, by + 4, { shirt: "#f4f1ea", hair: "#1d1412", skin: SKIN[1] }, Math.sin(beat * Math.PI) * 1.5);
    },
    bar({ x, y, level }) {
      for (let i = 0; i < 2 + level; i++) {
        const [px, py] = iso(x + 0.1 + i * 0.16, y + 0.05, 34);
        ctx.fillStyle = DANCE[i % DANCE.length];
        ctx.fillRect(px, py - 14, 4, 14);
      }
      box(x + 0.05, y + 0.55, 0.9, 0.4, 0, 30, "#c9813f", "#6e3b24", "#532b1b");
      box(x + 0.6, y + 0.05, 0.35, 0.5, 0, 30, "#c9813f", "#6e3b24", "#532b1b");
      for (const offset of [0.3, 0.6]) {
        const [px, py] = iso(x + offset, y + 0.75, 30);
        disc(px, py - 4, 3, 5, "#9ee7df");
      }
    },
    booth({ x, y }) {
      box(x + 0.06, y + 0.06, 0.88, 0.22, 0, 38, "#c02a6b", "#8c1c4d", "#6b1239");
      box(x + 0.06, y + 0.28, 0.22, 0.66, 0, 38, "#c02a6b", "#8c1c4d", "#6b1239");
      box(x + 0.28, y + 0.28, 0.66, 0.2, 0, 14, "#e0467f", "#9d2156", "#7a1742");
      box(x + 0.28, y + 0.48, 0.2, 0.46, 0, 14, "#e0467f", "#9d2156", "#7a1742");
      const [tx, ty] = iso(x + 0.68, y + 0.68, 16);
      disc(tx, ty, 13, 7, "#ffcf7a");
      ctx.fillStyle = "#1f6f50";
      ctx.fillRect(tx - 2, ty - 16, 5, 14);
    },
    laser({ x, y }) {
      box(x + 0.42, y + 0.42, 0.16, 0.16, 0, 70, "#77707f", "#4a4450", "#332f39");
      const [px, py] = iso(x + 0.5, y + 0.5, 76);
      disc(px, py, 9, 9, "#d9d4e0");
    },
    beams({ x, y, level }, beat, pulse, dropping) {
      const px = ORIGIN_X + (x - y) * HALF_W;
      const py = ORIGIN_Y + (x + y + 1) * HALF_H - 76;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineWidth = 2;
      for (let i = 0; i < 1 + level; i++) {
        const angle = (calm ? 0.6 : beat * (dropping ? 0.9 : 0.35)) + (i * Math.PI * 2) / (1 + level);
        ctx.strokeStyle = i % 2 ? "#2dd4bf77" : "#ff3d9a77";
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(angle) * 260, py + 60 + Math.sin(angle) * 110);
        ctx.stroke();
      }
      ctx.restore();
      glow(px, py, 24 + pulse * 10, pink);
    },
    bouncer({ x, y }, beat) {
      const [px, py] = iso(x + 0.5, y + 0.55);
      disc(px, py, 17, 8, "#0006");
      ctx.fillStyle = "#0e0c11";
      ctx.fillRect(px - 9, py - 18, 7, 18);
      ctx.fillRect(px + 2, py - 18, 7, 18);
      path([[px - 17, py - 46], [px + 17, py - 46], [px + 11, py - 16], [px - 11, py - 16]], "#16131a", "#ffb13b44");
      ctx.fillStyle = "#c98e62";
      ctx.fillRect(px - 13, py - 34, 26, 6);
      disc(px, py - 55, 9, 10, "#c98e62");
      ctx.fillStyle = "#050406";
      ctx.fillRect(px - 8, py - 58 + Math.sin(beat * Math.PI) * 0.5, 16, 4);
    },
    dj({ x, y }, beat, pulse) {
      const [px, py] = iso(x + 0.5, y + 0.3, 22);
      const nod = Math.abs(Math.sin(beat * Math.PI)) * 4;
      person(px, py, { shirt: "#8b5cf6", hair: "#2e294e", skin: SKIN[0] }, nod);
      ctx.strokeStyle = "#ffb13b";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(px, py - 36 - nod, 10, Math.PI, 0);
      ctx.stroke();
      box(x - 0.15, y + 0.55, 1.3, 0.42, 0, 30, "#40384a", "#2b1f38", "#1d1526");
      for (const offset of [0.15, 0.85]) {
        const [rx, ry] = iso(x + offset, y + 0.75, 31);
        disc(rx, ry, 12, 6, "#0a080c");
        disc(rx + Math.cos(beat * 3) * 7, ry + Math.sin(beat * 3) * 3, 2, 1.5, "#fff");
        disc(rx, ry, 3, 1.5, "#ff3d9a");
      }
      const [fx, fy] = iso(x + 0.5, y + 0.97, 14);
      glow(fx, fy, 22 + pulse * 14, amber);
    },
  };

  function person(x, y, look, bounce = 0, sway = 0) {
    disc(x, y, 11, 5, "#0005");
    ctx.fillStyle = "#17131b";
    ctx.fillRect(x - 6, y - 14, 4, 14 - bounce / 2);
    ctx.fillRect(x + 2, y - 14, 4, 14 - bounce / 2);
    ctx.fillStyle = look.shirt;
    ctx.beginPath();
    ctx.roundRect(x - 8 + sway, y - 29 - bounce, 16, 17, 6);
    ctx.fill();
    disc(x + sway, y - 36 - bounce, 7.5, 8, look.skin);
    ctx.fillStyle = look.hair;
    ctx.beginPath();
    ctx.arc(x + sway, y - 38 - bounce, 8, Math.PI, 0);
    ctx.fill();
  }

  // ---- clubbers ----

  const blocked = (x, y) => occupied[y * GRID + x];
  const inside = (x, y) => x >= 0 && y >= 0 && x < GRID && y < GRID;
  const NEIGHBORS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  /** Breadth-first route around the furniture. */
  function route(from, to) {
    const seen = new Map([[from.y * GRID + from.x, null]]);
    const queue = [from];
    for (const tile of queue) {
      if (tile.x === to.x && tile.y === to.y) {
        const steps = [];
        for (let t = tile; t !== from; t = seen.get(t.y * GRID + t.x)) steps.unshift(t);
        return steps;
      }
      for (const [dx, dy] of NEIGHBORS) {
        const next = { x: tile.x + dx, y: tile.y + dy };
        const key = next.y * GRID + next.x;
        if (inside(next.x, next.y) && !seen.has(key) && !blocked(next.x, next.y)) {
          seen.set(key, tile);
          queue.push(next);
        }
      }
    }
    return [];
  }

  function randomFreeTile() {
    for (let attempt = 0; attempt < 40; attempt++) {
      const tile = { x: Math.floor(Math.random() * GRID), y: Math.floor(Math.random() * GRID) };
      if (!blocked(tile.x, tile.y)) return tile;
    }
    return { x: GRID - 1, y: GRID - 1 };
  }

  function plan(guest) {
    const roll = Math.random();
    let goal = null;
    let activity = "idle";
    const spots = (type) => layout.filter((item) => item.type === type).flatMap((item) =>
      NEIGHBORS.map(([dx, dy]) => ({ x: item.x + dx, y: item.y + dy })))
      .filter((tile) => inside(tile.x, tile.y) && !blocked(tile.x, tile.y));
    if (roll < 0.6 && floor.length) {
      goal = pick(floor);
      activity = "dance";
    } else if (roll < 0.8 && spots("bar").length) {
      goal = pick(spots("bar"));
      activity = "drink";
    } else if (roll < 0.92 && spots("booth").length) {
      goal = pick(spots("booth"));
      activity = "lounge";
    }
    goal ??= randomFreeTile();
    const from = { x: Math.round(guest.x), y: Math.round(guest.y) };
    guest.path = route(from, { x: goal.x, y: goal.y });
    guest.activity = activity;
    guest.wait = 3 + Math.random() * 7;
  }

  function newGuest() {
    const tile = randomFreeTile();
    const guest = {
      x: tile.x, y: tile.y, shirt: pick(SHIRTS), hair: pick(HAIR), skin: pick(SKIN),
      path: [], wait: 0, activity: "idle", mood: null, moodTime: 0, coin: false,
      phase: Math.random() * Math.PI * 2,
    };
    plan(guest);
    return guest;
  }

  function update(dt) {
    while (clubbers.length < crowd) clubbers.push(newGuest());
    clubbers.length = Math.min(clubbers.length, crowd);
    for (const guest of clubbers) {
      const next = guest.path[0];
      if (next) {
        const dx = next.x - guest.x;
        const dy = next.y - guest.y;
        const distance = Math.hypot(dx, dy);
        const stride = dt * 1.6;
        if (distance <= stride) {
          guest.x = next.x;
          guest.y = next.y;
          guest.path.shift();
        } else {
          guest.x += (dx / distance) * stride;
          guest.y += (dy / distance) * stride;
        }
      } else {
        guest.wait -= dt;
        if (guest.wait <= 0) plan(guest);
      }
      guest.moodTime -= dt;
      if (guest.moodTime <= 0) {
        const show = Math.random() < 0.25;
        guest.mood = show ? (guest.activity === "drink" ? "🍸" : pick(MOODS)) : null;
        guest.moodTime = show ? 2 : 1 + Math.random() * 5;
      }
    }
    for (const floater of floaters) floater.age += dt;
    while (floaters.length && floaters[0].age >= 1.2) floaters.shift();
  }

  const feet = (guest) => iso(guest.x + 0.5, guest.y + 0.5);
  const coinPoint = (guest, beat) => {
    const [x, y] = feet(guest);
    return [x, y - 62 - (calm ? 0 : Math.abs(Math.sin(beat * Math.PI + guest.phase)) * 8)];
  };

  function drawGuest(guest, beat, dropping) {
    const x = ORIGIN_X + (guest.x - guest.y) * HALF_W;
    const y = ORIGIN_Y + (guest.x + guest.y + 1) * HALF_H;
    const dancing = !guest.path.length && guest.activity === "dance";
    const wave = Math.sin(beat * Math.PI + guest.phase);
    const bounce = dancing ? Math.abs(wave) * (dropping ? 10 : 6) : guest.path.length ? Math.abs(wave) * 2 : 0;
    person(x, y, guest, bounce, dancing ? Math.cos(beat * Math.PI + guest.phase) * 3 : 0);
    if (dancing) {
      ctx.strokeStyle = guest.skin;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x - 8, y - 24 - bounce);
      ctx.lineTo(x - 14, y - (wave > 0 ? 40 : 18) - bounce);
      ctx.moveTo(x + 8, y - 24 - bounce);
      ctx.lineTo(x + 14, y - (wave > 0 ? 18 : 40) - bounce);
      ctx.stroke();
    }
    if (guest.mood && !guest.coin) {
      disc(x + 14, y - 54, 11, 10, "#fff6ee");
      ctx.fillStyle = "#c02a6b";
      ctx.font = "14px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(guest.mood, x + 14, y - 49);
      ctx.textAlign = "start";
    }
  }

  const backdrop = layer(WIDTH, HEIGHT, room);
  const coin = layer(52, 52, () => {
    const x = 26, y = 26;
    paintGlow(x, y, 26, "#ffc34d99");
    disc(x, y, 11, 11, "#ffbe32");
    disc(x, y, 7.5, 7.5, "#ffe08a");
    ctx.fillStyle = "#8a5200";
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("¢", x, y + 4);
    ctx.textAlign = "start";
  });
  const banner = layer(WIDTH, 70, () => {
    ctx.textAlign = "center";
    ctx.font = "700 34px Bahnschrift, 'Arial Narrow', sans-serif";
    ctx.fillStyle = "#ffe1ef";
    ctx.shadowColor = "#ff3d9a";
    ctx.shadowBlur = 20;
    ctx.fillText("HYPE DROP! DOUBLE TIPS", WIDTH / 2, 36);
    ctx.shadowBlur = 0;
  });
  const depth = item => item.x + item.y;
  const byDepth = (a, b) => depth(a) - depth(b);

  function cacheObject(item) {
    const [x, y] = iso(item.x, item.y);
    const left = x - 48, top = y - 80;
    const animated = item.type === "dj" || item.type === "bouncer";
    const sprite = animated ? null : layer(96, 124, () => furniture[item.type](item), left, top);
    return { item, sprite, left, top };
  }

  function rebuild() {
    occupied.fill(0);
    floor = [];
    objects = [];
    for (const item of layout) {
      if (item.type === "dancefloor") {
        floor.push({ ...item, halo: tilePath(item, -0.04 * item.level), tile: tilePath(item, 0.07) });
      } else {
        occupied[item.y * GRID + item.x] = 1;
        objects.push(cacheObject(item));
      }
    }
    objects.sort((a, b) => byDepth(a.item, b.item));
    stars = layout.some(item => item.level > 1) && layer(WIDTH, HEIGHT, () => {
      // Upgrade stars
      ctx.font = "700 12px system-ui, sans-serif";
      ctx.fillStyle = "#ffd36b";
      ctx.textAlign = "center";
      for (const item of layout) {
        if (item.level > 1) ctx.fillText("★".repeat(item.level - 1), ...iso(item.x + 1, item.y + 1, 3));
      }
      ctx.textAlign = "start";
    });
  }

  return {
    setClub(club) {
      crowd = Math.min(28, club.crowd);
      // State syncs and tip collections usually leave the layout unchanged.
      if (layout.length === club.layout.length && layout.every((item, i) => {
        const other = club.layout[i];
        return item.type === other.type && item.x === other.x && item.y === other.y && item.level === other.level;
      })) return;
      layout = club.layout;
      rebuild();
      for (const guest of clubbers) {
        if (blocked(Math.round(guest.x), Math.round(guest.y))) {
          Object.assign(guest, randomFreeTile(), { path: [], wait: 0 });
        }
      }
    },
    clearCrowd() {
      clubbers = [];
      floaters = [];
    },
    /** Put tip coins over `count` guests. */
    setCoins(count) {
      count = Math.min(count, 8);
      let shown = 0;
      for (const guest of clubbers) if (guest.coin) shown++;
      if (shown === count) return;
      const bare = clubbers.filter((guest) => !guest.coin);
      while (shown < count && bare.length) {
        bare.splice(Math.floor(Math.random() * bare.length), 1)[0].coin = true;
        shown += 1;
      }
      for (const guest of clubbers) {
        if (shown <= count) break;
        if (guest.coin) {
          guest.coin = false;
          shown -= 1;
        }
      }
    },
    /** Take the coin under the pointer, or any coin when no point is given. */
    takeCoin(point, beat) {
      const guest = clubbers.find((entry) => {
        if (!entry.coin) return false;
        if (!point) return true;
        const [x, y] = coinPoint(entry, beat);
        return Math.hypot(point.x - x, point.y - y) < 24;
      });
      if (!guest) return null;
      guest.coin = false;
      const [x, y] = coinPoint(guest, beat);
      return { x, y };
    },
    float(x, y, text) {
      if (floaters.length >= 32) floaters.shift();
      floaters.push({ x, y, text, age: 0 });
    },
    draw({ dt, beat, hover, preview, selected, dropping }) {
      update(Math.max(0, Math.min(dt, 0.1)));
      const pulse = calm ? 0.3 : Math.max(0, 1 - (beat % 1) * 2.2);
      ctx.drawImage(backdrop, 0, 0);
      equalizer(beat, pulse);
      for (const item of floor) danceTile(item, beat, pulse, dropping);

      if (selected) path(diamond(selected.x, selected.y, 0.02), "#ffb13b33", "#ffb13b", 3);
      if (hover) {
        const color = preview?.ok === false ? "#ff6b6b" : "#fff2d6";
        path(diamond(hover.x, hover.y, 0.02), `${color}22`, color, 2);
      }

      // Merge moving guests with the pre-sorted furniture. This preserves
      // occlusion even as a guest moves behind a bar or a laser stand.
      ordered.length = clubbers.length;
      for (let i = 0; i < clubbers.length; i++) ordered[i] = clubbers[i];
      ordered.sort(byDepth);
      let cursor = 0;
      for (const object of objects) {
        const { item, sprite, left, top } = object;
        while (cursor < ordered.length && depth(ordered[cursor]) + 0.01 < depth(item)) {
          drawGuest(ordered[cursor++], beat, dropping);
        }
        if (item.type === "bar") furniture.bartender(item, beat);
        if (sprite) ctx.drawImage(sprite, left, top);
        else furniture[item.type](item, beat, pulse, dropping);
        if (item.type === "laser") furniture.beams(item, beat, pulse, dropping);
        if (item.type === "speaker") furniture.cones(item, pulse);
      }
      while (cursor < ordered.length) drawGuest(ordered[cursor++], beat, dropping);
      if (stars) ctx.drawImage(stars, 0, 0);

      // Ceiling spotlights sweeping the floor
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const sweep = calm ? 0 : beat * 0.25;
      [["#ffb13b", 0], ["#ff3d9a", 2.1], ["#8b5cf6", 4.2]].forEach(([color, offset], i) => {
        const [tx, ty] = iso(6 + Math.cos(sweep + offset) * 3.6, 6 + Math.sin(sweep * 1.3 + offset) * 3.6);
        const sourceX = 260 + i * 290;
        path([[sourceX - 8, -10], [sourceX + 8, -10], [tx + 62, ty], [tx - 62, ty]], `${color}${dropping ? "26" : "14"}`);
        disc(tx, ty, 62, 30, `${color}22`);
      });
      if (dropping && !calm) {
        ctx.fillStyle = `rgba(255, 61, 154, ${pulse * 0.08})`;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }
      ctx.restore();

      for (const guest of clubbers) {
        if (!guest.coin) continue;
        const [x, y] = coinPoint(guest, beat);
        ctx.drawImage(coin, x - 26, y - 26);
      }
      ctx.textAlign = "center";
      ctx.font = "700 20px Bahnschrift, 'Arial Narrow', sans-serif";
      for (const floater of floaters) {
        ctx.globalAlpha = 1 - floater.age / 1.2;
        ctx.fillStyle = "#ffd36b";
        ctx.fillText(floater.text, floater.x, floater.y - floater.age * 40);
      }
      ctx.globalAlpha = 1;
      if (dropping) {
        ctx.drawImage(banner, 0, 0);
      }
      ctx.textAlign = "start";
    },
  };
}
