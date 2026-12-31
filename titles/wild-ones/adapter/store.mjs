import { createHash, randomBytes, randomUUID } from "node:crypto";
import { credit } from "./grants.mjs";

export const tokenHash = token => createHash("sha256").update(token).digest("hex");

// One web process owns the live sockets. Serialize launches and resets per Player,
// including the time spent awaiting MongoDB. Never re-use a retired socket set.
export class Launches {
  #active = new Map();
  #pending = new Map();
  #retired = new Map();

  constructor(store) {
    this.store = store;
  }

  current({ playerId, sessionId }) {
    const live = this.#active.get(playerId);
    if (live?.sessionId === sessionId && live.until > Date.now()) return live;
  }

  #drop(live) {
    this.#active.delete(live.playerId);
    clearTimeout(live.timer);
    for (const close of live.sockets) close();
  }

  forUpgrade(identity) {
    if (!this.#pending.has(identity.playerId)) return this.current(identity);
  }

  exclusive(playerId, callback) {
    const previous = this.#pending.get(playerId);
    const operation = (previous ?? Promise.resolve()).catch(() => {})
      .then(() => callback(this.#active.get(playerId))).finally(() => {
        if (this.#pending.get(playerId) === operation) this.#pending.delete(playerId);
      });
    this.#pending.set(playerId, operation);
    return operation;
  }

  change(identity, reset = false) {
    const { playerId, sessionId, playerName } = identity;
    return this.exclusive(playerId, async old => {
      if (this.#retired.has(sessionId) || (reset && !this.current(identity))) return;
      if (old) {
        if (old.sessionId !== sessionId) {
          // Caddy cannot issue fresh signatures for a superseded Title Session.
          this.#retired.set(old.sessionId, true);
          setTimeout(() => this.#retired.delete(old.sessionId), 601_000).unref();
        }
        this.#drop(old);
      }
      const profile = await this.store.profile(identity, reset);
      const launch = {
        playerId, sessionId, dname: playerName, userId: profile.id,
        launchId: randomUUID(), snum: randomBytes(32).toString("base64url"),
        expiresAt: new Date(Date.now() + 300_000),
        until: Date.now() + 12 * 3600_000, sockets: new Set()
      };
      await this.store.activate(launch);
      launch.timer = setTimeout(() => this.#drop(launch), launch.until - Date.now()).unref();
      this.#active.set(playerId, launch);
      return launch;
    });
  }
}

export function mongoStore(db, { createProfile, canonicalName }) {
  const users = db.collection("users");
  const sessions = db.collection("sessions");
  const invites = db.collection("invites");

  return {
    async init() {
      await users.createIndex({ playerId: 1 }, { unique: true });
      await users.createIndex({ "faGrants.grantId": 1 }, { unique: true, sparse: true });
      await sessions.createIndex({ tokenHash: 1 }, { unique: true });
      await sessions.createIndex({ playerId: 1, launchId: 1, owner: 1, createdAt: -1 });
      await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await invites.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
      await invites.createIndex({ recipient: 1, sender: 1 }, { unique: true });
      await invites.createIndex({ sender: 1 });
    },
    ping: () => db.command({ ping: 1 }, { timeoutMS: 1500 }),
    credit: (grant, resource, connected) => credit(users, grant, resource, connected),

    async profile({ playerId, playerName: dname }, reset) {
      const projection = reset ? { faGrants: 1, faLastGrant: 1 } : { id: 1, dname: 1 };
      const existing = await users.findOne({ playerId }, { projection });
      if (existing && !reset) {
        if (existing.dname !== dname) {
          await users.updateOne({ playerId }, { $set: { dname, usr: dname, dnameCanonical: canonicalName(dname) } });
        }
        return existing;
      }
      // Replace atomically on reset. A fresh numeric id fences any in-flight
      // match rewards or purchases still addressed to the previous profile.
      const { value: id } = await db.collection("counters").findOneAndUpdate(
        { _id: "player" }, { $inc: { value: 1 } }, { upsert: true, returnDocument: "after" }
      );
      if (id >= 900_000_000) throw new Error("Reserved bot ID range");
      const profile = createProfile({ id, dname });
      delete profile.passwordHash;
      // Reset progression, never the durable record of already-applied grants.
      if (existing?.faGrants) {
        profile.faGrants = existing.faGrants;
        profile.faLastGrant = existing.faLastGrant;
      }
      await users.replaceOne({ playerId }, { ...profile, playerId }, { upsert: true });
      return profile;
    },

    async activate({ playerId, userId, sessionId, launchId, snum, expiresAt }) {
      await sessions.deleteMany({ playerId });
      await sessions.insertOne({ playerId, userId, sessionHash: tokenHash(sessionId),
        launchId, tokenHash: tokenHash(snum), expiresAt });
      await invites.deleteMany({ sender: playerId });
    },

    read: ({ playerId, userId }) => users.findOne({ playerId, id: userId }, {
      projection: { _id: 0, dname: 1, playerId: 1, gold: 1, treats: 1, ownedPets: 1,
        userWeaponsOwned: 1, userAccessories: 1, xp: 1 }
    }),

    async friends({ playerId, friendIds }) {
      if (!friendIds.length) return [];
      const filter = { $in: friendIds, $ne: playerId };
      const roster = await users.find({ playerId: filter }, {
        projection: { _id: 0, playerId: 1, dname: 1 }
      }).toArray();
      const incoming = await invites.find({ recipient: playerId, sender: filter,
        expiresAt: { $gt: new Date() } }, { projection: { _id: 0, sender: 1, room: 1 } }).toArray();
      const rooms = new Map(incoming.map(i => [i.sender, i.room]));
      return roster.map(friend => ({ ...friend, room: rooms.get(friend.playerId) }));
    },

    async invite({ playerId, launchId }, recipient) {
      // Only the engine can attest to a created room. Ignore client room names.
      const room = await sessions.findOne({ launchId, playerId, owner: true,
        gameJoinExpiresAt: { $gt: new Date() } }, { sort: { createdAt: -1 } });
      if (!room) return false;
      await invites.updateOne({ sender: playerId, recipient },
        { $set: { room: room.gameId, expiresAt: room.gameJoinExpiresAt } }, { upsert: true });
      return true;
    }
  };
}
