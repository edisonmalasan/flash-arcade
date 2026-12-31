import { connect } from "node:net";
import { Transform, pipeline } from "node:stream";

const empty = Buffer.alloc(0);

export function frame(packet) {
  const json = JSON.stringify(packet);
  const size = Buffer.byteLength(json);
  if (size > 999999) throw new Error("Oversize frame");
  const bytes = Buffer.allocUnsafe(size + 6);
  bytes.write(String(size).padStart(6, "0"), 0, "ascii");
  bytes.write(json, 6);
  return bytes;
}

// The movie speaks a POST-like preamble followed by six ASCII decimal digits
// per JSON body. Neither TCP segments nor WebSocket messages delimit packets.
export class Protocol extends Transform {
  #bytes = empty;
  #partial;
  #scope;
  #authenticated = false;

  constructor(live, friendIds) {
    super();
    this.live = live;
    this.friendIds = friendIds;
  }

  #handshake() {
    const marker = this.#bytes.indexOf("\r\n\r\n");
    if (marker > 8192 || (marker < 0 && this.#bytes.length > 8192)) throw new Error("Oversize handshake");
    if (marker < 0) return false;
    const first = this.#bytes.subarray(0, marker).toString().split("\r\n")[0];
    const match = /^POST (\/[^\s]+) HTTP\/1\.1$/.exec(first);
    if (!match) throw new Error("Expected POST");
    const url = new URL(match[1], "http://protocol.local");
    const path = /^\/[^/]*\/(lobby|game|ladder)\/?$/.exec(url.pathname);
    if (!path) throw new Error("Invalid scope");
    this.#scope = path[1];
    let target = "/fa/" + this.#scope;
    if (this.#scope === "game") {
      const guid = url.searchParams.get("guid");
      const session = url.searchParams.get("session");
      if (!guid || !/^[\w-]{43}$/.test(session ?? "")) throw new Error("Missing game ticket");
      target += "?" + new URLSearchParams({ guid, session });
    }
    this.push(Buffer.from("POST " + target + " HTTP/1.1\r\n\r\n"));
    this.#consume(marker + 4);
    return true;
  }

  #consume(size) {
    this.#partial = undefined;
    this.#bytes = size === this.#bytes.length ? empty : this.#bytes.subarray(size);
  }

  #sanitize(packet) {
    const { dname, snum, userId, expiresAt, launchId } = this.live;
    const { command } = packet;
    if (typeof command !== "string") throw new Error("Invalid packet");
    if (command === "logIn" || command === "start_server_connect") {
      if (this.#authenticated) throw new Error("Repeated login");
      const lobby = this.#scope === "lobby" && command === "logIn";
      if (lobby) {
        if (packet.snum !== snum || Date.now() >= expiresAt.getTime()) throw new Error("Stale login");
      } else if (this.#scope !== "game" || command !== "start_server_connect") {
        throw new Error("Wrong scope");
      }
      this.#authenticated = true;
      return { command, dname, uid: userId, userId: dname, ...(lobby && { snum }),
        faLaunch: launchId, faFriends: this.friendIds };
    }
    if (!this.#authenticated && command !== "ping") throw new Error("Login required");
    // Leaderboard detail uses snum as a public numeric lookup key.
    for (const key of Object.keys(packet)) {
      if (key === "snum" && command === "leaderboard_player_fetch" && /^\d+$/.test(String(packet.snum))) continue;
      if (/^(?:uid|userid|dname|snum|account|user_key|fb_sig_user|faLaunch|faFriends|isBot|__proto__|constructor|hasOwnProperty)$/i.test(key)) {
        delete packet[key];
      }
    }
    return packet;
  }

  _transform(chunk, encoding, done) {
    try {
      // Read complete frames directly from the incoming chunk. Only fragmented
      // messages need storage, grown geometrically to avoid quadratic copying.
      const used = this.#bytes.length;
      if (!used) {
        this.#bytes = chunk;
      } else {
        const size = used + chunk.length;
        if (!this.#partial || this.#partial.length < size) {
          this.#partial = Buffer.allocUnsafe(Math.max(size, used * 2));
          this.#bytes.copy(this.#partial);
        }
        chunk.copy(this.#partial, used);
        this.#bytes = this.#partial.subarray(0, size);
      }
      if (!this.#scope && !this.#handshake()) return done();
      while (this.#bytes.length >= 6) {
        const prefix = this.#bytes.toString("latin1", 0, 6);
        if (!/^\d{6}$/.test(prefix)) throw new Error("Invalid length");
        const end = 6 + Number(prefix);
        if (this.#bytes.length < end) break;
        const packet = JSON.parse(this.#bytes.toString("utf8", 6, end));
        this.#consume(end);
        const clean = this.#sanitize(packet);
        // v26 acknowledges renderer state, but only bot.controller.js chooses actions.
        if (clean.command !== "bot_action") this.push(frame(clean));
      }
      done();
    } catch (error) {
      done(error);
    }
  }
}

export function bridge(stream, live, friendIds, game) {
  const tcp = connect(game);
  const close = () => {
    live.sockets.delete(close);
    stream.destroy();
    tcp.destroy();
  };
  live.sockets.add(close);
  tcp.setNoDelay(true);
  tcp.setTimeout(300_000, close);
  stream.once("close", close);
  tcp.once("close", close);
  pipeline(stream, new Protocol(live, friendIds), tcp, close);
  tcp.pipe(stream);
}
