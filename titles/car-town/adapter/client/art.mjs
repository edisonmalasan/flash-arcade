// Original procedural vector art. A car is a side profile (x forward, z up) that is either drawn
// flat (drag strip) or extruded across its width into a 2.5D isometric body (garage, showroom).
const COS = Math.cos(Math.PI / 6);
const SIN = 0.5;

const SHAPES = {
  coupe: { w: 26, body: [[-50, 10], [-50, 25], [-34, 29], [24, 27], [48, 21], [52, 10]], cabin: [[-30, 28], [-16, 43], [10, 43], [26, 27]], wheels: [-31, 32], r: 11 },
  wedge: { w: 27, body: [[-52, 10], [-52, 31], [-30, 32], [54, 15], [55, 9]], cabin: [[-32, 31], [-18, 42], [2, 40], [26, 23]], wheels: [-33, 33], r: 11 },
  van: { w: 27, body: [[-50, 11], [-50, 30], [42, 30], [52, 22], [52, 11]], cabin: [[-50, 29], [-48, 55], [22, 55], [40, 30]], wheels: [-32, 33], r: 11 },
  fastback: { w: 27, body: [[-52, 10], [-52, 27], [26, 27], [50, 22], [53, 10]], cabin: [[-46, 27], [-10, 43], [8, 42], [24, 27]], wheels: [-31, 33], r: 12, wing: true },
  roadster: { w: 25, body: [[-48, 10], [-49, 23], [-36, 28], [20, 26], [46, 22], [50, 10]], cabin: [[-16, 26], [-12, 34], [-4, 34], [14, 36], [22, 26]], wheels: [-30, 31], r: 11 },
  truck: { w: 29, body: [[-54, 15], [-54, 35], [48, 35], [56, 26], [56, 15]], cabin: [[-6, 35], [-4, 60], [22, 60], [34, 35]], wheels: [-34, 34], r: 15 },
  gt: { w: 29, body: [[-52, 9], [-52, 26], [-20, 29], [8, 23], [50, 17], [56, 8]], cabin: [[-26, 27], [-10, 39], [6, 37], [22, 22]], wheels: [-33, 34], r: 12, wing: true },
  proto: { w: 30, body: [[-56, 8], [-54, 24], [-30, 28], [-4, 20], [34, 22], [58, 9]], cabin: [[-18, 23], [-2, 37], [14, 35], [30, 20]], wheels: [-36, 36], r: 12, wing: true },
};

export function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount);
  return `rgb(${mix(n >> 16)},${mix((n >> 8) & 255)},${mix(n & 255)})`;
}

export function poly(g, points, fill, stroke, width = 1) {
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = width; g.lineJoin = "round"; g.stroke(); }
}

const disc = (g, x, y, r, fill) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); };

function wheel(g, x, z, r, spin) {
  disc(g, x, -z, r, "#17181c");
  disc(g, x, -z, r * 0.62, "#9aa1ab");
  g.strokeStyle = "#3b3f48";
  g.lineWidth = 2;
  for (let i = 0; i < 5; i += 1) {
    const a = spin + (i * Math.PI * 2) / 5;
    g.beginPath();
    g.moveTo(x, -z);
    g.lineTo(x + Math.cos(a) * r * 0.6, -z + Math.sin(a) * r * 0.6);
    g.stroke();
  }
  disc(g, x, -z, r * 0.18, "#e9e4d8");
}

const flip = (points) => points.map(([x, z]) => [x, -z]);
const inset = (points, f) => {
  const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const cz = points.reduce((s, p) => s + p[1], 0) / points.length;
  return points.map(([x, z]) => [cx + (x - cx) * f, cz + (z - cz) * f]);
};

// Side-plane details, drawn in (x, -z) coordinates on the near flank.
function details(g, shape, paint, decal, spin) {
  const glass = inset(shape.cabin, 0.76);
  poly(g, flip(glass), "#7fb7c4", "#1d1f24", 1.5);
  poly(g, flip([glass[1], glass[2], [glass[2][0] - 6, glass[0][1] + 2], [glass[1][0] - 3, glass[0][1] + 2]]), "rgba(255,255,255,.28)");

  g.save();
  g.beginPath();
  flip(shape.body).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.clip();
  const contrast = paint === "#f4ead5" || paint === "#b9c0c8" || paint === "#f2a93b" ? "#1d1f24" : "#f4ead5";
  if (decal === "stripes") {
    g.fillStyle = contrast;
    g.fillRect(-60, -23, 120, 3);
    g.fillRect(-60, -18, 120, 2);
  } else if (decal === "flame") {
    poly(g, [[54, -26], [10, -23], [28, -20], [-6, -18], [24, -15], [4, -11], [56, -9]], "#ffcf4a", "#e4572e", 2);
  } else if (decal === "bolt") {
    poly(g, [[-22, -28], [4, -28], [-6, -20], [12, -20], [-18, -8], [-8, -18], [-26, -18]], "#ffe45c", "#1d1f24", 1.5);
  } else if (decal === "checker") {
    g.fillStyle = contrast;
    for (let i = 0; i < 10; i += 1) for (let j = 0; j < 3; j += 1) if ((i + j) % 2) g.fillRect(-52 + i * 5, -30 + j * 5, 5, 5);
  } else if (decal === "number") {
    disc(g, -3, -19, 9, "#f4ead5");
    g.fillStyle = "#1d1f24";
    g.font = "bold 12px Bahnschrift, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("27", -3, -18);
  }
  g.restore();

  const front = Math.max(...shape.body.map((p) => p[0]));
  const rear = Math.min(...shape.body.map((p) => p[0]));
  g.fillStyle = "#fff3b0";
  g.fillRect(front - 7, -19, 6, 4);
  g.fillStyle = "#ff3b30";
  g.fillRect(rear + 1, -24, 4, 6);
  g.fillStyle = "#1d1f24";
  g.fillRect(-4, -24, 7, 2);
  for (const x of shape.wheels) {
    g.beginPath();
    g.arc(x, -shape.r, shape.r + 3, Math.PI, 0);
    g.fillStyle = "#1d1f24";
    g.fill();
    if (spin !== null) wheel(g, x, shape.r, shape.r, spin);
  }
}

export function drawWheels(g, shapeName, spin) {
  const shape = SHAPES[shapeName] ?? SHAPES.coupe;
  for (const x of shape.wheels) wheel(g, x, shape.r, shape.r, spin);
}

function wing(g, shape, paint) {
  if (!shape.wing) return;
  const x = shape.body[1][0];
  const z = shape.body[1][1];
  g.fillStyle = "#1d1f24";
  g.fillRect(x + 6, -z - 9, 3, 10);
  poly(g, [[x - 2, -z - 9], [x + 17, -z - 11], [x + 17, -z - 7], [x - 2, -z - 5]], shade(paint, -0.25), "#1d1f24");
}

export function drawCarSide(g, shapeName, paint, decal, x, y, scale = 1, spin = 0) {
  const shape = SHAPES[shapeName] ?? SHAPES.coupe;
  g.save();
  g.translate(x, y);
  g.scale(scale, scale);
  g.fillStyle = "rgba(0,0,0,.35)";
  g.beginPath();
  g.ellipse(0, 0, 60, 6, 0, 0, Math.PI * 2);
  g.fill();
  wing(g, shape, paint);
  poly(g, flip(shape.cabin), shade(paint, -0.08), "#1d1f24", 2);
  poly(g, flip(shape.body), paint, "#1d1f24", 2);
  details(g, shape, paint, decal, spin);
  g.restore();
}

/** Isometric car centred on ground point (x, y). Length runs down-right, width runs down-left. */
export function drawCarIso(g, shapeName, paint, decal, x, y, scale = 1) {
  const shape = SHAPES[shapeName] ?? SHAPES.coupe;
  const w = shape.w;
  const P = (px, py, pz) => [(px - py) * COS, (px + py) * SIN - pz];
  g.save();
  g.translate(x, y);
  g.scale(scale, scale);
  poly(g, [P(-58, -w - 4, 0), P(60, -w - 4, 0), P(60, w + 6, 0), P(-58, w + 6, 0)], "rgba(0,0,0,.28)");
  // Far-side wheels peek out from under the body.
  for (const wx of shape.wheels) {
    g.save();
    g.transform(COS, SIN, 0, 1, w * COS, -w * SIN);
    disc(g, wx, -shape.r, shape.r, "#111216");
    g.restore();
  }
  const extrude = (profile, half, base) => {
    for (let i = 0; i < profile.length; i += 1) {
      const [x1, z1] = profile[i];
      const [x2, z2] = profile[(i + 1) % profile.length];
      const nx = -(z2 - z1); // outward normal for a clockwise side profile
      const nz = x2 - x1;
      if (nx * 0.6 + nz * 0.8 <= 0) continue;
      const light = nz > Math.abs(nx) ? 0.22 : -0.22;
      poly(g, [P(x1, -half, z1), P(x2, -half, z2), P(x2, half, z2), P(x1, half, z1)], shade(base, light), "#1d1f24", 1);
    }
  };
  const cap = (profile, half, fill) => poly(g, profile.map(([px, pz]) => P(px, half, pz)), fill, "#1d1f24", 1.5);

  extrude(shape.body, w, paint);
  cap(shape.body, w, paint);
  const cabinHalf = w - 6;
  extrude(shape.cabin, cabinHalf, paint);
  cap(shape.cabin, cabinHalf, shade(paint, -0.08));
  // Windscreen: the cabin's forward-most sloping face.
  const n = shape.cabin.length;
  const [ax, az] = shape.cabin[n - 2];
  const [bx, bz] = shape.cabin[n - 1];
  const at = (t) => [ax + (bx - ax) * t, az + (bz - az) * t];
  const [t1, t2] = [at(0.12), at(0.86)];
  poly(g, [P(t1[0], -cabinHalf + 3, t1[1]), P(t2[0], -cabinHalf + 3, t2[1]), P(t2[0], cabinHalf - 3, t2[1]), P(t1[0], cabinHalf - 3, t1[1])], "#8cc6d3", "#1d1f24", 1);

  g.save();
  g.transform(COS, SIN, 0, 1, -w * COS, w * SIN);
  wing(g, shape, paint);
  details(g, shape, paint, decal, 0.4);
  g.restore();
  g.restore();
}

export function drawMechanic(g, x, y, t, working, colour) {
  const bob = Math.sin(t * (working ? 10 : 2)) * (working ? 2 : 1);
  g.save();
  g.translate(x, y);
  g.fillStyle = "rgba(0,0,0,.3)";
  g.beginPath();
  g.ellipse(0, 0, 13, 5, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#30343d";
  g.fillRect(-7, -16, 5, 16);
  g.fillRect(2, -16, 5, 16);
  g.fillStyle = colour;
  g.fillRect(-9, -36 + bob, 18, 22);
  disc(g, 0, -44 + bob, 8, "#d9a27a");
  g.fillStyle = "#f2a93b";
  g.fillRect(-9, -53 + bob, 18, 7);
  g.save();
  g.translate(8, -31 + bob);
  g.rotate(working ? Math.sin(t * 12) * 0.7 - 0.3 : 0.9);
  g.fillStyle = colour;
  g.fillRect(0, -3, 13, 6);
  g.fillStyle = "#cfd4db";
  g.fillRect(11, -5, 9, 3);
  g.fillRect(17, -7, 4, 8);
  g.restore();
  g.restore();
}
