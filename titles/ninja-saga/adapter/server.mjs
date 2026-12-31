import { spawn } from "node:child_process";
import mysql from "mysql2/promise";
import { gateway } from "./gateway.mjs";
import { endpoints } from "./identity.mjs";
import { mysqlStore } from "./saves.mjs";

const env = process.env;
if (!env.FA_GATEWAY_HMAC_SECRET) throw new Error("Missing gateway secret");
let urls;
try { urls = endpoints(env); } catch { urls = {}; } // /health reports missing assets.
const php = spawn("php", ["-d", "opcache.enable_cli=1", "-S", "127.0.0.1:8080", "public/index.php"], {
  stdio: "inherit", env: { ...env, FA_ENDPOINTS: JSON.stringify(urls) },
});
const scheduler = spawn("php", ["artisan", "schedule:work"], { stdio: "inherit" });
let stopping = false;
for (const child of [php, scheduler]) {
  child.on("exit", () => { if (!stopping) process.exit(1); });
}
const db = mysqlStore(mysql.createPool({
  host: env.DB_HOST, user: env.DB_USERNAME, password: env.DB_PASSWORD,
  database: env.DB_DATABASE, connectTimeout: 1800, connectionLimit: 12,
}));
const server = gateway(db).listen(5059);
process.on("SIGTERM", () => {
  stopping = true;
  scheduler.kill();
  php.kill();
  server.close(() => process.exit(0));
});
