import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";

const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const skip = process.platform === "win32" && !existsSync(bash) && "Requires Git Bash";

function runBackup(listStatus = 0) {
  return spawnSync(bash, ["-s"], {
    cwd: new URL("../", import.meta.url),
    encoding: "utf8",
    input: `
      RESTIC_REPOSITORY=fixture
      RESTIC_PASSWORD=fixture
      docker() {
        case "$1" in
          exec) echo dump ;;
          volume)
            printf '%s\\n' fa_legacy unrelated_fa_data fa-social-wars_saves fa_legacy fa-backyard-monsters_db
            return ${listStatus} ;;
          run) echo "archive $4" ;;
          *) return 1 ;;
        esac
      }
      restic() { echo "restic $1"; }
      source ./backup-saves.sh
    `,
  });
}

test("backs up legacy and per-Title volumes once and skips unrelated names", { skip }, () => {
  const result = runBackup();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.match(/^archive .+$/gm), [
    "archive fa-backyard-monsters_db:/source:ro",
    "archive fa-social-wars_saves:/source:ro",
    "archive fa_legacy:/source:ro",
  ]);
  assert.match(result.stdout, /restic backup/);
});

test("a failed Docker volume listing prevents snapshot upload and pruning", { skip }, () => {
  const result = runBackup(1);
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stdout, /restic /);
});
