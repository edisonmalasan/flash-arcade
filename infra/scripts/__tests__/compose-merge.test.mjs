import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildMergedComposeArgs, discoverTitleComposeSpecs } from "../compose-merge.mjs";
import { buildLocalDockerPlan, buildLocalDockerEnv } from "../docker-local.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..");

test("every Title docker-compose.title.yml resolves build context cleanly to repo root", () => {
  const specs = discoverTitleComposeSpecs(repoRoot);
  assert.equal(specs.length, 13, `expected 13 integrated Titles, found ${specs.length}`);
  for (const spec of specs) {
    assert.equal(
      spec.resolvesToRepoRoot,
      true,
      `titles/${spec.slug}/docker-compose.title.yml context '${spec.rawContext}' with projectDir '${spec.projectDir}' must resolve to repo root`,
    );
    assert.match(spec.command, new RegExp(`-p fa-${spec.slug}`));
  }

  const merged = buildMergedComposeArgs(repoRoot);
  assert.ok(merged.startsWith("-f infra/docker-compose.yml "));
});

test("production Caddy, Nginx SPA, and Docker Compose security config invariants hold", () => {
  const caddyfile = readFileSync(path.join(repoRoot, "infra", "caddy", "Caddyfile"), "utf8");
  assert.ok(caddyfile.includes("handle /api/gateway/*"), "Caddyfile must block /api/gateway/* publicly");
  assert.ok(caddyfile.includes("handle /api/internal/*"), "Caddyfile must block /api/internal/* publicly");
  assert.ok(caddyfile.includes("dns cloudflare"), "Caddyfile must configure Cloudflare DNS-01 wildcard TLS");

  const caddyDockerfile = readFileSync(path.join(repoRoot, "infra", "Dockerfile.caddy"), "utf8");
  assert.ok(
    caddyDockerfile.includes("github.com/caddy-dns/cloudflare"),
    "Dockerfile.caddy must compile caddy-dns/cloudflare plugin",
  );

  const coreCompose = readFileSync(path.join(repoRoot, "infra", "docker-compose.yml"), "utf8");
  assert.ok(coreCompose.includes("dockerfile: Dockerfile.caddy"), "docker-compose.yml must build Dockerfile.caddy");
  assert.ok(coreCompose.includes("CLOUDFLARE_API_TOKEN"), "docker-compose.yml must pass CLOUDFLARE_API_TOKEN to Caddy");
  assert.ok(coreCompose.includes("FA_ACME_EMAIL"), "docker-compose.yml must pass FA_ACME_EMAIL to Caddy");

  const nginxConf = readFileSync(path.join(repoRoot, "infra", "nginx.web.conf"), "utf8");
  assert.ok(
    nginxConf.includes("try_files $uri $uri/ /index.html;"),
    "nginx.web.conf must support SPA client-side routes",
  );
  assert.ok(nginxConf.includes("X-Frame-Options"), "nginx.web.conf must set security headers");
});

test("local Docker test stack enforces security boundaries and zero-TLS localhost routing", () => {
  const localCaddy = readFileSync(path.join(repoRoot, "infra", "caddy", "Caddyfile.local"), "utf8");
  assert.ok(localCaddy.includes("auto_https off"), "Caddyfile.local must disable ACME HTTPS locally");
  assert.ok(localCaddy.includes("handle /api/gateway/*"), "Caddyfile.local must block /api/gateway/*");
  assert.ok(localCaddy.includes("handle /api/internal/*"), "Caddyfile.local must block /api/internal/*");
  assert.ok(localCaddy.includes("handle /health"), "Caddyfile.local must block /health publicly");
  assert.ok(localCaddy.includes("handle /_fa/internal*"), "Caddyfile.local must block /_fa/internal* publicly");
  assert.ok(localCaddy.includes("http://assets.localhost:8080"), "Caddyfile.local must serve staged assets locally");

  const localCompose = readFileSync(path.join(repoRoot, "infra", "docker-compose.local.yml"), "utf8");
  assert.ok(localCompose.includes("8080:8080"), "docker-compose.local.yml must expose port 8080");
  assert.ok(localCompose.includes("FA_PLAY_SUBDOMAIN_SUFFIX: play.localhost"), "local compose uses play.localhost");

  const env = buildLocalDockerEnv("/tmp/fake-assets");
  assert.equal(env.FA_PUBLIC_URL, "http://localhost:8080");
  assert.equal(env.FA_ASSET_CDN_BASE_URL, "http://assets.localhost:8080");

  const plan = buildLocalDockerPlan({ titles: ["empires-and-allies", "wild-ones"] });
  assert.equal(plan.length, 3);
  assert.ok(plan[0].args.includes("infra/docker-compose.local.yml"));
  assert.ok(plan[1].args.includes("--project-directory"));
  assert.ok(plan[2].args.includes("infra/docker-compose.wild-ones.local.yml"));
});
