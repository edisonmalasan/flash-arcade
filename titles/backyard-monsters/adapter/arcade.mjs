import { Denied, gameSessions, identity, slug } from "./session.mjs";
import { grant, grantPath } from "./grants.mjs";
import { authorizeYard, normalize, projection, publicYard } from "./policy.mjs";

async function check(probe) {
  let timeout;
  try {
    await Promise.race([probe(), new Promise((_, reject) => {
      timeout = setTimeout(reject, 2000);
    })]);
    return "ok";
  } catch {
    return "error";
  } finally {
    clearTimeout(timeout);
  }
}

export function createAdapter(db, redis, env) {
  const gateway = env.FA_GATEWAY_HMAC_SECRET;
  const sessions = gameSessions(redis, env.SECRET_KEY);
  const assets = env.FA_ASSET_CDN_BASE_URL.replace(/\/+$/, "") + "/" + slug;
  if (!gateway || gateway === env.SECRET_KEY) throw new Error("Separate gateway and game secrets required");

  async function gate(ctx, next) {
    ctx.set("Cache-Control", "private, no-store");
    if (ctx.path.startsWith("/_fa/internal")) {
      ctx.set("Cache-Control", "no-store");
      if (ctx.path !== grantPath || ctx.method !== "POST") {
        ctx.status = 404;
        return;
      }
      // Parse only the internal JSON request. Its own signature is verified
      // in bind, before any game route or database access.
      if (ctx.is("application/json")) {
        try {
          return await next();
        } catch (error) {
          if (error.status !== 400 && error.status !== 413) throw error;
        }
      }
      ctx.status = 400;
      ctx.body = { ok: false, code: "INVALID_REQUEST", message: "Expected a JSON Admin Grant." };
      return;
    }
    if (ctx.method === "GET" && ctx.path === "/health") {
      const [storage, cache] = await Promise.all([
        check(() => db.ping()),
        check(async () => {
          if (await redis.ping() !== "PONG") throw new Error();
        }),
      ]);
      const ok = storage === "ok" && cache === "ok";
      ctx.status = ok ? 200 : 503;
      ctx.body = {
        status: ok ? "ok" : "degraded", titleSlug: slug,
        emulator: { repo: "https://github.com/bym-refitted/backyard-monsters-refitted", pinnedCommit: "4be7fb2" },
        checks: { [db.checkName ?? "postgresql"]: storage, [redis.checkName ?? "redis"]: cache },
        timestamp: new Date().toISOString(),
      };
      return;
    }
    try {
      ctx.state.identity = identity(ctx.headers, gateway);
      if (!/^\/[a-zA-Z0-9_.\/-]*$/.test(ctx.path) || ctx.path.includes("..")) throw new Denied();
      if (ctx.method === "GET" && (/^\/(assets|gamestage)\//.test(ctx.path) ||
          ctx.path === "/gameloader.swf" || ctx.path === "/bymr-4be7fb2.swf")) {
        // Only the CDN location is cached here. The CDN owns the file validator.
        ctx.set("Cache-Control", "private, max-age=300");
        ctx.redirect(assets + ctx.path);
        return;
      }
      await next();
    } catch (e) {
      if (!(e instanceof Denied)) throw e;
      ctx.status = e.status;
      ctx.body = { error: "Access denied" };
    }
  }

  async function bind(ctx, next) {
    if (ctx.path === grantPath) return grant(ctx, db, sessions, gateway);
    const id = ctx.state.identity;
    const launch = ctx.path === "/launch" && ctx.method === "GET";
    await db.transaction(id, async store => {
      const account = launch ? null : await sessions.requireToken(id, ctx.headers.authorization);
      const user = await store.player(launch);
      if (!user || user.banned || (account && account.userid !== user.userid)) throw new Denied();
      if (launch) {
        const token = await sessions.issue(id, user.userid);
        store.closeChat(user.userid);
        ctx.body = {
          serverUrl: env.BASE_URL, language: "en", token,
          loaderUrl: assets + "/gameloader.swf", gameUrl: assets + "/bymr-4be7fb2.swf",
          assetUrl: assets, chatUrl: env.BASE_URL.replace(/^http/, "ws") + "/chat",
        };
        return;
      }
      if (ctx.path === "/save/reset" && ctx.method === "POST") {
        if (ctx.request.body?.confirm !== "RESET" || !ctx.is("application/json")) throw new Denied();
        await store.reset(user);
        // Rotate even within one Title Session to invalidate in-flight old client saves.
        ctx.body = { error: 0, token: await sessions.issue(id, user.userid) };
        return;
      }

      const friends = new Set(await store.friends(id.friendIds));
      friends.delete(user.userid);
      normalize(ctx, user.userid, friends);
      ctx.authUser = user;
      ctx.sessionType = account.sessionType;
      ctx.sessionId = account.sessionId;
      ctx.meetsDiscordAgeCheck = true; // native flag now means "gateway verified"
      ctx.state.gameToken = ctx.headers.authorization.slice(7);
      delete ctx.headers.authorization;

      await projection.run({ userid: user.userid, friends }, async () => {
        const body = ctx.request.body;
        const foreign = await authorizeYard(ctx.path, body, user, store);
        await next();
        if (foreign && ctx.status === 200 && ctx.body?.error === 0) {
          if (ctx.path.endsWith("/load") && body.type.endsWith("attack")) {
            await store.bindAttack(foreign, ctx.body);
          }
          ctx.body = publicYard(ctx.body);
        }
        if (ctx.path.endsWith("/neighbours/get") && ctx.body?.bases) {
          ctx.body.bases = ctx.body.bases.filter(row => friends.has(row.userid) || row.userid === 0);
        }
      });
    });
  }

  async function upgrade(request, server) {
    try {
      const player = await sessions.handshake(Object.fromEntries(request.headers), gateway);
      if (new URL(request.url).pathname !== "/chat") return new Response(null, { status: 404 });
      const data = { userId: null, displayName: "", lastMsgAt: 0, player };
      if (server.upgrade(request, { data })) return;
      return new Response(null, { status: 426 });
    } catch (e) {
      return new Response(null, { status: e instanceof Denied ? e.status : 503 });
    }
  }

  async function chatMessage(socket, data, dispatch) {
    const { userid } = socket.data.player;
    try {
      await sessions.requireSocket(socket.data.player);
      const frame = JSON.parse(data.toString());
      if (frame.type === "auth" && frame.userId !== userid) throw new Denied();
    } catch {
      socket.close(1008);
      return;
    }
    return dispatch(socket, data);
  }

  return { gate, bind, upgrade, chatMessage };
}
