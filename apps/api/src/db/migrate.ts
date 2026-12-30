import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveMigrationsDir(): string {
  const candidates = [
    path.resolve(__dirname, "..", "..", "drizzle"),
    path.resolve(__dirname, "..", "drizzle"),
    path.resolve(process.cwd(), "apps", "api", "drizzle"),
    path.resolve(process.cwd(), "drizzle"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not locate apps/api/drizzle SQL migrations directory (checked: ${candidates.join(", ")})`);
}

export async function runPostgresMigrations(pool: Pool): Promise<string[]> {
  const migrationsDir = resolveMigrationsDir();
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS fa_schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await pool.query<{ filename: string }>(
    "SELECT filename FROM fa_schema_migrations",
  );
  const applied = new Set(appliedRes.rows.map((r) => r.filename));
  const newlyApplied: string[] = [];

  for (const filename of files) {
    if (applied.has(filename)) continue;
    const sql = readFileSync(path.join(migrationsDir, filename), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(
        "INSERT INTO fa_schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
        [filename],
      );
      await client.query("COMMIT");
      newlyApplied.push(filename);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  return newlyApplied;
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required to run PostgreSQL migrations.");
    process.exit(1);
  }
  const pool = new Pool({ connectionString: databaseUrl });
  runPostgresMigrations(pool)
    .then((applied) => {
      console.log(
        applied.length > 0
          ? `Applied PostgreSQL migrations: ${applied.join(", ")}`
          : "PostgreSQL schema is already up to date.",
      );
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
