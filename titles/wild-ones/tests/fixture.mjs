import { once } from "node:events";
import { createServer, connect } from "node:net";
import { randomUUID } from "node:crypto";
import { signGatewayHeaders } from "../../../packages/shared/dist/headers-node.js";
import { adapter } from "../adapter/server.mjs";
import { mongoStore } from "../adapter/store.mjs";

export const origin = "https://wild-ones.play.arcade.test";
export const secret = "test-gateway-secret";
export const alice = "12345678-1111-4111-8111-123456789001";
export const bob = "12345678-1111-4111-8111-123456789002";
export const eve = "12345678-1111-4111-8111-123456789003";

export function signed(overrides = {}) {
  return signGatewayHeaders({
    titleSlug: "wild-ones", playerRole: "Player", playerId: alice,
    playerName: "Alice", sessionId: "session-a", friendIds: [], ...overrides
  }, secret);
}

// Exercise the production store's filters and projections without a Mongo daemon.
function matches(doc, query) {
  return Object.entries(query).every(([key, v]) => {
    if (key === "faGrants.grantId") {
      const ids = (doc.faGrants ?? []).map(receipt => receipt.grantId);
      return v?.$ne ? !ids.includes(v.$ne) : ids.includes(v);
    }
    if (v?.$in) return v.$in.includes(doc[key]) && doc[key] !== v.$ne;
    if (v?.$gt) return doc[key] > v.$gt;
    return doc[key] === v;
  });
}

class Collection {
  rows = [];
  find(query, { projection } = {}) {
    const rows = this.rows.filter(doc => matches(doc, query));
    return { toArray: () => rows.map(doc => projection ?
      Object.fromEntries(Object.entries(doc).filter(([key]) => projection[key])) : doc) };
  }
  findOne(query, options) {
    const doc = this.find(query, options).toArray()[0];
    const match = options?.projection?.faGrants?.$elemMatch;
    if (doc && match) doc.faGrants = doc.faGrants.filter(item => matches(item, match));
    return doc;
  }
  findOneAndUpdate(query, update) {
    const doc = this.findOne(query) ?? this.insertOne({ ...query, value: 0 });
    doc.value += update.$inc.value;
    return doc;
  }
  insertOne(doc) { this.rows.push(doc); return doc; }
  deleteMany(query) { this.rows = this.rows.filter(doc => !matches(doc, query)); }
  replaceOne(query, doc) { this.deleteMany(query); this.insertOne(doc); }
  updateOne(query, update, options) {
    const doc = this.findOne(query) ?? (options?.upsert && this.insertOne(query));
    if (!doc) return { modifiedCount: 0 };
    Object.assign(doc, update.$set);
    for (const [key, value] of Object.entries(update.$inc ?? {})) doc[key] += value;
    for (const [key, value] of Object.entries(update.$push ?? {})) (doc[key] ??= []).push(value);
    return { modifiedCount: 1 };
  }
}

export async function fixture(t, accept, local) {
  const collections = {};
  const db = {
    collection: name => collections[name] ??= new Collection(),
    command: () => Promise.resolve({ ok: 1 })
  };
  const store = mongoStore(db, {
    canonicalName: name => name.toLowerCase(),
    createProfile: ({ id, dname }) => ({ id, dname, serialNumber: randomUUID(), gold: 200, treats: 15,
      xp: 0, level: 0, statPoints: 50, ownedPets: { "1": { gold: 3 } },
      userWeaponsOwned: { mortar: 99 }, passwordHash: "never sent" })
  });
  const connections = [];
  const engine = createServer(socket => {
    connections.push(socket);
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  const host = "127.0.0.1";
  engine.listen(0, host);
  await once(engine, "listening");
  const game = { host, port: engine.address().port };
  // Node-only seam stands in for ws framing after the real HTTP upgrade.
  const server = adapter({ store, secret, origin, cdnBase: local ? undefined : "https://cdn.test/", local, game,
    accept: accept ?? ((req, socket, head, ready) => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      ready(socket);
    })
  });
  server.listen(0, host);
  await once(server, "listening");
  const port = server.address().port;
  const peers = [];
  t.after(() => {
    for (const s of [...peers, ...connections]) s.destroy();
    server.closeAllConnections();
    server.close();
    engine.close();
  });

  async function request(path, headers = signed(), json) {
    return fetch("http://" + host + ":" + port + path, {
      headers: { ...headers, ...(json && { "content-type": "application/json" }) },
      redirect: "manual", method: json ? "POST" : "GET", body: JSON.stringify(json)
    });
  }
  async function play(headers = signed()) {
    const res = await request("/play?uid=evil&dname=evil&snum=evil", headers);
    const page = await res.text();
    return { page, vars: JSON.parse(/const parameters = (.*);/.exec(page)[1]) };
  }
  async function upgrade(headers = signed(), from = origin) {
    const socket = connect({ host, port });
    peers.push(socket);
    const lines = Object.entries(headers).map(([key, value]) => key + ": " + value);
    socket.write(["GET /socket HTTP/1.1", "Host: " + host, "Connection: Upgrade", "Upgrade: websocket",
      "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Origin: " + from,
      ...lines, "", ""].join("\r\n"));
    const [data] = await once(socket, "data");
    return { status: Number(data.toString().split(" ")[1]), headers: data.toString(), socket };
  }
  return { request, play, upgrade, game, port, connections, engine, db, ...collections };
}
