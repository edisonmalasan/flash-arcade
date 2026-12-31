import { timingSafeEqual } from "node:crypto";
import { evictionSignature, verify, requireAccess } from "../adapter/identity.mjs";

const evicted = new Set();

export function evict(io, req, res, secret = process.env.FA_GATEWAY_HMAC_SECRET) {
  const session = req.headers["x-fa-session-hash"];
  const time = req.headers["x-fa-timestamp"];
  const signature = req.headers["x-fa-signature"];
  if (req.method !== "POST" || !secret || !/^[a-f0-9]{64}$/.test(session) || !/^\d+$/.test(time) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > 30 || !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(evictionSignature(session, time, secret)))) {
    res.writeHead(403).end();
    return;
  }
  // Close Engine.IO itself so this includes polling, WebSocket, and every
  // namespace. Cover handshakes that began just before the revocation.
  evicted.add(session);
  setTimeout(() => evicted.delete(session), 310000).unref();
  for (const client of Object.values(io.engine.clients)) {
    const identity = client.request.fa;
    if (identity?.session === session) {
      identity.grantRevoked = true;
      for (const socket of identity.sockets ?? []) socket.disconnect(true);
      client.close(true);
    }
  }
  res.writeHead(204).end();
}

export async function current(db, identity, charId) {
  const params = [identity.player, identity.session];
  let sql = "SELECT id, session_key, fa_friends FROM users WHERE fa_player = ? AND fa_session = ?";
  if (charId !== undefined) {
    requireAccess(["number", "string"].includes(typeof charId) &&
      /^[1-9]\d*$/.test(String(charId)) && Number.isSafeInteger(Number(charId)));
    sql += " AND EXISTS (SELECT 1 FROM characters WHERE user_id = users.id AND id = ?)";
    params.push(Number(charId));
  }
  const row = await db.queryOne(sql, params);
  requireAccess(row && !evicted.has(identity.session));
  identity.friends = JSON.parse(row.fa_friends);
  return row;
}

// Engine.IO polling and upgrade requests carry a client-supplied sid. Even
// a valid gateway signature cannot attach to another Player's transport.
export function secureEngine(io, db, secret = process.env.FA_GATEWAY_HMAC_SECRET) {
  io.engine.use(async (req, _res, next) => {
    try {
      const identity = verify(req.headers, secret);
      const sid = req._query.sid;
      if (sid) {
        const owner = io.engine.clients[sid]?.request?.fa;
        requireAccess(owner?.session === identity.session && owner.player === identity.player);
      }
      await current(db, identity);
      req.fa = identity;
      next();
    } catch {
      next(new Error("Unauthorized transport"));
    }
  });
}

export function secureNamespace(namespace, db) {
  namespace.use((socket, next) => {
    socket.fa = socket.request.fa;
    if (!socket.fa || evicted.has(socket.fa.session)) return next(new Error("Missing identity"));
    const check = () => current(db, socket.fa, socket.faCharacter);
    // Also close idle sockets and polling sessions when no packets arrive.
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try { await check(); }
      catch { socket.disconnect(true); }
      finally { checking = false; }
    }, 2000);
    timer.unref();
    (socket.fa.sockets ??= new Set()).add(socket);
    const cleanup = () => {
      clearInterval(timer);
      socket.fa.sockets.delete(socket);
      socket.conn.off("close", cleanup);
    };
    // A namespace that fails to connect never emits "disconnect".
    socket.conn.once("close", cleanup);
    socket.once("disconnect", cleanup);
    let pending = Promise.resolve();
    socket.use(([event, packet], accept) => {
      pending = pending.then(async () => {
        if (!socket.connected) return;
        if (event === "auth" || event === "System.auth") {
          requireAccess(!socket.faCharacter && packet?.character_id != null);
          socket.faCharacter = packet.character_id;
          const user = await check();
          packet.session_key = user.session_key;
          packet.character_id = Number(socket.faCharacter);
          packet.account_id = packet.user_id = user.id;
        } else {
          requireAccess(socket.faCharacter);
          await check();
        }
        if (socket.connected) accept();
      }).catch(() => socket.disconnect(true));
    });
    next();
  });
}

export function canJoin(room, guest) {
  if (!room.password && !room.friendsOnly) return true;
  const host = room.host.socket.fa;
  return guest.fa.friends.includes(host.player) && host.friends.includes(guest.fa.player);
}
