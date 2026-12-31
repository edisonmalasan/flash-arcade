// v26 assets/json/Levels.dat, indexed by (Player Level - 1). The web
// container has no game asset mount. Only cumulative XP is needed here.
const catalogXp = [
  0, 2, 97, 283, 562, 841, 1213, 1585, 2050, 2515,
  2980, 3445, 4003, 4561, 5119, 5677, 6328, 6979, 7630, 8281,
  9025, 9769, 10513, 11257, 12094, 12931, 13768, 14605, 15535, 16465,
  17395, 18325, 19441, 20557, 21673, 22789, 24091, 25393, 26695, 27997,
  29485, 30973, 32461, 33949, 35623, 37297, 38971, 40645, 42505, 44365,
  46225, 48085, 50131, 52177, 54223, 56269, 58501, 60733, 62965, 65197,
  67522, 69847, 72172, 74497, 76822, 79240, 81658, 84076, 86494, 88912,
  91330, 93841, 96352, 98863, 101374, 103885, 106396, 108907, 111511, 114115,
  116719, 119323, 121927, 124531, 127135, 129739, 132436, 135133, 137830, 140527,
  143224, 145921, 148618, 151315, 154012, 156709, 159406, 162103, 164800, 167497
];

// 94c6a6b shared/levels.js and game/client/client.bot.js use
// thresholdForLevel(level - 1), then 5,580 XP per post-catalog level.
export function xpForLevel(level) {
  return catalogXp[level - 1] ?? catalogXp.at(-1) + (level - catalogXp.length) * 5580;
}

// The engine derives progression from XP. The stored level starts at zero
// and can lag behind rewards. Its lookup skips 1000 at the final threshold.
export function levelFromXp(xp) {
  for (let level = 1; level < 1000; level++) {
    if (xp < xpForLevel(level + 1)) return level;
  }
  return 1001;
}
