import { createHash, randomBytes, randomInt } from "node:crypto";
import { Forbidden, projection } from "./social.mjs";
import { applyGrant } from "./grants.mjs";

// The upstream session row carries the RPC token and monotonically increasing
// save receipt. Its ID is derived from the gateway cookie, never exposed to Flash.
function sessionKey({ playerId, sessionId }) {
  return createHash("sha256").update(JSON.stringify([playerId, sessionId])).digest("hex");
}

export function createStore({
  db, ensureLoginAccount, resetProfileToStarter, buildResponse, latestStoredImage, encodeArgbPng, npcs = [],
}) {
  async function allocate(identity) {
    const { playerId: accountId, playerName: username } = identity;
    const id = sessionKey(identity);
    const tab = randomBytes(16).toString("hex");
    // Both numeric IDs are unique in Account. Reserve low IDs for system and
    // starter profiles. Collisions roll back the entire transaction.
    const playfishUid = randomInt(1_000_000, 2_000_000_000);
    const account = await db.$transaction(async tx => {
      const owner = await tx.account.upsert({
        where: { id: accountId },
        create: {
          id: accountId, username, usernameKey: accountId, firstName: username, lastName: "",
          pinEnabled: false, pinHash: "", pinSalt: "",
          playfishUid, networkUid: String(playfishUid),
        },
        update: { username, firstName: username },
      });
      const prior = await tx.session.findUnique({ where: { id } });
      if (owner.disabled || (prior && prior.expiresAt <= new Date())) throw new Forbidden();

      // Keep revoked IDs past the full +/-300 second signature window.
      const expired = new Date(0);
      await tx.session.deleteMany({
        where: { accountId, expiresAt: expired, lastSeenAt: { lt: new Date(Date.now() - 601000) } },
      });
      await tx.session.updateMany({
        where: { accountId, expiresAt: { gt: expired } },
        data: { expiresAt: expired, lastSeenAt: new Date(), rpcSessionToken: "" },
      });
      const active = {
        csrfToken: tab, expiresAt: new Date(Date.now() + 12 * 3600_000), lastSeenAt: new Date(),
        rpcSessionToken: "", rpcSaveVersion: 0, rpcSaveTime: 0, rpcSaveDigest: "",
      };
      await tx.session.upsert({
        where: { id }, update: active, create: { id, accountId, tokenHash: id, ...active },
      });
      return owner;
    });
    await ensureLoginAccount(account);
    return tab;
  }

  async function current(identity, tab) {
    if (typeof tab !== "string" || !tab) throw new Forbidden();
    const sessionId = sessionKey(identity);
    // Check revocation and account state in the same statement. The host
    // polls this every ten seconds and never needs the session's save receipt.
    const account = await db.account.findUnique({
      where: {
        id: identity.playerId, disabled: false,
        sessions: { some: { id: sessionId, csrfToken: tab, expiresAt: { gt: new Date() } } },
      },
    });
    if (!account) throw new Forbidden();
    return { ...account, sessionId };
  }

  return {
    check: () => db.$queryRaw`SELECT 1`,
    grant: (body, resource) => db.$transaction(tx => applyGrant(tx, body, resource)),
    async claim(identity) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await allocate(identity);
        } catch (error) {
          if (error.code !== "P2002" || attempt >= 3) throw error;
        }
      }
    },
    current,
    async image(identity, uid, type) {
      const target = await db.account.findMany({
        where: { id: { in: [identity.playerId, ...identity.friendIds] }, disabled: false },
        select: { networkUid: true },
      });
      if (!target.some(a => a.networkUid === uid)) throw new Forbidden();
      const image = await latestStoredImage(uid, type);
      return image && encodeArgbPng(image.data, image.width, image.height);
    },
    async reset(identity, tab) {
      const account = await current(identity, tab);
      await resetProfileToStarter(account.networkUid, account, "Player requested Game Save reset");
    },
    async rpc(identity, tab, body) {
      const account = await current(identity, tab);
      const friends = identity.friendIds.length === 0 ? [] : await db.account.findMany({
        where: { id: { in: identity.friendIds }, disabled: false }, select: { networkUid: true },
      });
      account.arcade = projection(account.networkUid, friends.map(f => f.networkUid), npcs);
      const result = await buildResponse(body, account);
      return result.response;
    },
  };
}

// One Title process. Serialize claims, resets and RPCs involving the same
// restaurants, including simultaneous A-to-B and B-to-A swaps. Reserve all
// keys synchronously before waiting so there is no lock-order cycle.
export function restaurantQueue() {
  const tails = new Map();
  return async (keys, work) => {
    const previous = keys.map(key => tails.get(key));
    let release;
    const done = new Promise(resolve => { release = resolve; });
    for (const key of keys) tails.set(key, done);
    try {
      await Promise.all(previous);
      return await work();
    } finally {
      release();
      for (const key of keys) if (tails.get(key) === done) tails.delete(key);
    }
  };
}
