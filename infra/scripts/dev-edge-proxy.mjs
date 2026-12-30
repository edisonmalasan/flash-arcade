#!/usr/bin/env node
/**
 * Local development edge reverse proxy mirroring infra/caddy/Caddyfile and
 * titles/<slug>/Caddyfile.snippet for live end-to-end verification without Docker/Caddy.
 *
 * Routes:
 *   - http://localhost:<port>/api/*          -> Core API (FA_API_URL, default http://127.0.0.1:4000)
 *   - http://localhost:<port>/*              -> Web Hub (FA_WEB_STATIC_DIR or FA_WEB_URL)
 *   - http://<slug>.play.localhost:<port>/_fa/redeem*   -> Core API with X-FA-Title-Slug
 *   - http://<slug>.play.localhost:<port>/health        -> 404 (blocked publicly, ADR 0005)
 *   - http://<slug>.play.localhost:<port>/_fa/internal* -> 404 (blocked publicly, Contract §8.2)
 *   - http://<slug>.play.localhost:<port>/*             -> forward_auth -> inject signed X-FA-* -> Title upstream
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

const EDGE_PORT = Number.parseInt(process.env.FA_EDGE_PORT ?? "8080", 10);
const EDGE_HOST = process.env.FA_EDGE_HOST ?? "127.0.0.1";
const API_URL = new URL(process.env.FA_API_URL ?? "http://127.0.0.1:4000");
const WEB_URL = process.env.FA_WEB_URL ? new URL(process.env.FA_WEB_URL) : null;
const WEB_STATIC_DIR = process.env.FA_WEB_STATIC_DIR
  ? path.resolve(process.env.FA_WEB_STATIC_DIR)
  : WEB_URL
    ? null
    : path.join(repoRoot, "apps", "web", "dist");
const PLAY_SUFFIX = (process.env.FA_PLAY_SUBDOMAIN_SUFFIX ?? "play.localhost").toLowerCase();
const RUFFLE_SHARED_DIR = process.env.FA_RUFFLE_DIR
  ? path.resolve(process.env.FA_RUFFLE_DIR)
  : path.join(homedir(), ".flash-arcade", "assets", "_shared", "ruffle-2026-12-30");

const SIGNED_FORWARD_HEADERS = [
  "x-fa-player-id",
  "x-fa-player-name",
  "x-fa-player-role",
  "x-fa-title-slug",
  "x-fa-session-id",
  "x-fa-friend-ids",
  "x-fa-timestamp",
  "x-fa-signature",
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
};

function parseOverrides(raw) {
  const out = new Map();
  if (!raw || !raw.trim()) return out;
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    const obj = JSON.parse(trimmed);
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string" && v.trim()) out.set(k.toLowerCase(), new URL(v.trim()));
    }
    return out;
  }
  for (const part of trimmed.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const slug = part.slice(0, eq).trim().toLowerCase();
    const url = part.slice(eq + 1).trim();
    if (slug && url) out.set(slug, new URL(url));
  }
  return out;
}

function loadTitleUpstreams() {
  const map = new Map();
  const titlesDir = path.join(repoRoot, "titles");
  if (existsSync(titlesDir)) {
    for (const dirent of readdirSync(titlesDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const manifestPath = path.join(titlesDir, dirent.name, "title.manifest.json");
      if (!existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (manifest.slug && manifest.service?.internalPort) {
          map.set(
            String(manifest.slug).toLowerCase(),
            new URL(`http://127.0.0.1:${manifest.service.internalPort}`),
          );
        }
      } catch {
        // Ignore malformed manifests during discovery
      }
    }
  }
  for (const [slug, url] of parseOverrides(process.env.FA_TITLE_UPSTREAM_OVERRIDES)) {
    map.set(slug, url);
  }
  return map;
}

const titleUpstreams = loadTitleUpstreams();

function extractTitleSlug(hostHeader) {
  if (!hostHeader) return null;
  const host = hostHeader.split(":")[0].toLowerCase();
  const dotSuffix = `.${PLAY_SUFFIX}`;
  if (!host.endsWith(dotSuffix)) return null;
  const slug = host.slice(0, host.length - dotSuffix.length);
  return slug && !slug.includes(".") ? slug : null;
}

function stripClientFaHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (lower.startsWith("x-fa-")) continue;
    out[k] = v;
  }
  return out;
}

async function runForwardAuth(req, slug) {
  const headers = {
    "x-fa-title-slug": slug,
    "x-forwarded-host": req.headers.host ?? `${slug}.${PLAY_SUFFIX}:${EDGE_PORT}`,
  };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  if (req.headers.authorization) headers.authorization = req.headers.authorization;

  const res = await fetch(`${API_URL.origin}/api/gateway/forward-auth`, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    let message = `Gateway authorization failed (${res.status})`;
    try {
      const json = await res.json();
      if (json?.error?.message) message = json.error.message;
    } catch {
      // ignore non-json
    }
    return { ok: false, status: res.status, message };
  }

  const signed = {};
  for (const name of SIGNED_FORWARD_HEADERS) {
    const val = res.headers.get(name);
    if (val !== null) signed[name] = val;
  }
  return { ok: true, signed };
}

function proxyHttp(req, res, targetUrl, extraHeaders = {}, overridePath = null) {
  const reqHeaders = {
    ...stripClientFaHeaders(req.headers),
    host: targetUrl.host,
    "x-forwarded-host": req.headers.host ?? "",
    "x-forwarded-proto": "http",
    ...extraHeaders,
  };

  const proxyReq = http.request(
    {
      hostname: targetUrl.hostname,
      port: targetUrl.port || 80,
      method: req.method,
      path: overridePath ?? req.url,
      headers: reqHeaders,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          error: {
            code: "UPSTREAM_UNAVAILABLE",
            message: `Upstream ${targetUrl.origin} unreachable: ${err.message}`,
          },
        }),
      );
    }
  });

  req.pipe(proxyReq);
}

function serveStaticWeb(req, res) {
  if (!WEB_STATIC_DIR || !existsSync(WEB_STATIC_DIR)) {
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    res.end("Web Hub dist/ not built and FA_WEB_URL not configured.");
    return;
  }

  const urlObj = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  let relPath = decodeURIComponent(urlObj.pathname).replace(/^\/+/, "");
  if (!relPath) relPath = "index.html";

  let filePath = path.resolve(WEB_STATIC_DIR, relPath);
  if (!filePath.startsWith(WEB_STATIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    filePath = path.join(WEB_STATIC_DIR, "index.html");
  }
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const headers = { "content-type": contentType };
  if (relPath === "sw.js" || relPath === "index.html") {
    headers["cache-control"] = "no-cache";
  }
  res.writeHead(200, headers);
  res.end(readFileSync(filePath));
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url ?? "/").split("?")[0];
  const slug = extractTitleSlug(req.headers.host);

  if (slug) {
    if (urlPath === "/health" || urlPath.startsWith("/_fa/internal")) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    if (urlPath.startsWith("/_fa/redeem")) {
      proxyHttp(req, res, API_URL, { "x-fa-title-slug": slug });
      return;
    }

    if (urlPath.startsWith("/_fa/ruffle/") && (req.method === "GET" || req.method === "HEAD")) {
      const name = urlPath.slice("/_fa/ruffle/".length);
      if (/^[A-Za-z0-9._-]+$/.test(name) && existsSync(RUFFLE_SHARED_DIR)) {
        const fp = path.resolve(RUFFLE_SHARED_DIR, name);
        if (fp.startsWith(RUFFLE_SHARED_DIR) && existsSync(fp) && statSync(fp).isFile()) {
          const ext = path.extname(fp).toLowerCase();
          const buf = readFileSync(fp);
          res.writeHead(200, {
            "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
            "content-length": String(buf.length),
            "cache-control": "public, max-age=3600",
          });
          res.end(req.method === "HEAD" ? undefined : buf);
          return;
        }
      }
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const upstream = titleUpstreams.get(slug);
    if (!upstream) {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { code: "UNKNOWN_TITLE", message: `Unknown title '${slug}'.` } }));
      return;
    }

    try {
      const auth = await runForwardAuth(req, slug);
      if (!auth.ok) {
        const acceptsHtml = (req.headers.accept ?? "").includes("text/html");
        if (acceptsHtml) {
          res.writeHead(auth.status, { "content-type": "text/html; charset=utf-8" });
          res.end(
            `<!doctype html><html><body style="font-family:sans-serif;background:#0b0e17;color:#eef;padding:32px">` +
              `<h1>Title Session Required (${auth.status})</h1><p>${auth.message}</p>` +
              `<p><a style="color:#ffd23f" href="http://localhost:${EDGE_PORT}/">Return to Flash Arcade Hub</a></p>` +
              `</body></html>`,
          );
        } else {
          res.writeHead(auth.status, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: { code: "FORWARD_AUTH_DENIED", message: auth.message } }));
        }
        return;
      }
      proxyHttp(req, res, upstream, auth.signed);
    } catch (err) {
      res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          error: {
            code: "GATEWAY_ERROR",
            message: err instanceof Error ? err.message : String(err),
          },
        }),
      );
    }
    return;
  }

  // Hub origin
  if (urlPath === "/_dev/proxy-health") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        ok: true,
        apiUrl: API_URL.origin,
        webMode: WEB_URL ? WEB_URL.origin : WEB_STATIC_DIR,
        titles: [...titleUpstreams.entries()].map(([k, v]) => [k, v.origin]),
      }),
    );
    return;
  }

  if (urlPath.startsWith("/api/gateway/") || urlPath.startsWith("/api/internal/")) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  if (urlPath.startsWith("/api/") || urlPath.startsWith("/_fa/redeem")) {
    proxyHttp(req, res, API_URL);
    return;
  }

  if (WEB_URL) {
    proxyHttp(req, res, WEB_URL);
  } else {
    serveStaticWeb(req, res);
  }
});

// Authenticated WebSocket upgrade bridge for Title subdomains (e.g., Wild Ones)
server.on("upgrade", async (req, socket, head) => {
  const slug = extractTitleSlug(req.headers.host);
  if (!slug) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  const upstream = titleUpstreams.get(slug);
  if (!upstream) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  try {
    const auth = await runForwardAuth(req, slug);
    if (!auth.ok) {
      socket.write(`HTTP/1.1 ${auth.status} Unauthorized\r\n\r\n`);
      socket.destroy();
      return;
    }
    const cleanHeaders = {
      ...stripClientFaHeaders(req.headers),
      host: upstream.host,
      ...auth.signed,
    };
    const upstreamSocket = net.connect(
      Number.parseInt(upstream.port || "80", 10),
      upstream.hostname,
      () => {
        const lines = [`${req.method} ${req.url} HTTP/1.1`];
        for (const [k, v] of Object.entries(cleanHeaders)) {
          if (Array.isArray(v)) {
            for (const item of v) lines.push(`${k}: ${item}`);
          } else if (v !== undefined) {
            lines.push(`${k}: ${v}`);
          }
        }
        upstreamSocket.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(socket);
        socket.pipe(upstreamSocket);
      },
    );
    upstreamSocket.on("error", () => socket.destroy());
    socket.on("error", () => upstreamSocket.destroy());
  } catch {
    socket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    socket.destroy();
  }
});

server.listen(EDGE_PORT, EDGE_HOST, () => {
  console.log(
    `Flash Arcade Dev Edge Proxy listening on http://${EDGE_HOST}:${EDGE_PORT} (play suffix: *.${PLAY_SUFFIX}, ${titleUpstreams.size} titles registered)`,
  );
});
