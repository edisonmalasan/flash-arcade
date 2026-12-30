// Local development only (imported by local.mjs): two pretend Friends so the Friends panel works.
import { newSave } from "./game.mjs";
import { openStore } from "./store.mjs";

const demo = [
  ["00000000-0000-4000-8000-0000000000d1", "Dex (demo)", 3, { model: "hawk", paint: "#2f9e8f", decal: "flame", engine: 1, turbo: 0, tires: 1 }],
  ["00000000-0000-4000-8000-0000000000d2", "Mara (demo)", 6, { model: "apex", paint: "#7b4fb5", decal: "stripes", engine: 1, turbo: 1, tires: 1 }],
];

export function seedDemoFriends(dbPath) {
  const store = openStore(dbPath);
  for (const [id, name, level, car] of demo) {
    if (store.load(id)) continue;
    const save = newSave(name);
    save.level = level;
    save.cars.push(car);
    save.activeCar = car.model;
    store.save(id, save);
  }
  store.close();
  return demo.map(([id]) => id);
}
