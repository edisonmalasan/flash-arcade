import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

export const pin = "b0ed9a3200f34cdfc2c3daa3290f0de757a6c97c";
const upstream = "https://github.com/wman810/millionaire-city-rebuilt.git";

// Read only the pinned Git objects. Never check out the archive or desktop runtime.
export function build(output, source = process.env.FA_MCITY_UPSTREAM) {
  const cwd = source || mkdtempSync(join(tmpdir(), "mc-src-"));
  function git(...args) {
    return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  }
  try {
    if (!source) {
      git("init", "-q");
      git("remote", "add", "origin", upstream);
      git("fetch", "-q", "--depth=1", "--filter=blob:none", "origin", pin);
    }
    const files = git("ls-tree", "-r", pin, "--", "LICENSE", "NOTICE.md", "packages/shared/src",
      "apps/server/src/commandHandlers", "apps/server/src/commandHandlers.ts",
      "apps/server/src/saveDefaults", "apps/server/src/saveDefaults.ts", "apps/server/src/rules.ts",
      "apps/server/src/saveTree.ts", "apps/server/src/launcherHtml.ts", "apps/server/src/serverApp.ts",
      "apps/server/src/repository.ts")
      .trim().split("\n").map(line => {
        const [, , hash, file] = line.split(/\s+/);
        return { hash, file };
      });
    if (!source) git("fetch", "-q", "--no-tags", "origin", ...files.map(f => f.hash));

    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "package.json"), '{"type":"module"}\n');
    for (const { file, hash } of files) {
      let code = git("cat-file", "blob", hash);
      const target = join(output, file.replace(/\.ts$/, ".js"));
      mkdirSync(dirname(target), { recursive: true });
      if (file.endsWith(".ts")) {
        code = overlay(file, code);
        const shared = relative(dirname(target), join(output, "packages/shared/src/index.js")).replaceAll("\\", "/");
        code = code.replaceAll('"@mcity/shared"', JSON.stringify(shared));
        code = ts.transpileModule(code, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
        }).outputText;
      }
      writeFileSync(target, code);
    }
  } finally {
    if (!source) rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

function section(code, start, end) {
  const from = code.indexOf(start);
  const to = code.indexOf(end, from + 1);
  if (from < 0 || to < 0) throw new Error("Missing upstream section " + start);
  return code.slice(from, to);
}

function overlay(file, code) {
  if (file.endsWith("/saveDefaults/tutorial.ts")) {
    // A completed city with HQ never uses the parsed map. Keep timer and
    // mission normalization on every update, but split tiles only for repair.
    const tiles = section(code, "  const terrainTiles = parseChunkSet", "  const hasHeadQuarter =");
    const repair = section(code, "  if (!needsTutorialRepair)", "  changed =");
    code = code.replace(tiles, "").replace(repair, repair + tiles);
  }
  if (file.endsWith("/repository.ts")) {
    // Keep the compatibility checks without the singleton's automatic reset logic.
    return [
      section(code, "function isLegacyBrokenUniverse", "function usesLegacyMutedGameConfig"),
      section(code, "function getProfileContainer", "function getPlayerCompanyContainer"),
      "export { isLegacyBrokenUniverse, isLegacyBrokenGameConfig };",
    ].join("\n");
  }
  if (file.endsWith("/serverApp.ts")) {
    // Keep pure asset and offline payment helpers only. No Express or local server.
    return [
      'import fs from "node:fs"; import path from "node:path";',
      section(code, "const ITEM_RULE_FILES", "interface ServerApp"),
      section(code, "function dataAssetPath", "function createCaseInsensitiveAssetMiddleware"),
      section(code, "function resolveCaseInsensitiveFile", "function isTruthyQueryValue"),
      section(code, "function createArchivedItemSwfSet", "function safeJsonParse"),
      section(code, "function applyOfflinePayment", "function createLocalProfileResponse"),
      "export { resolveCaseInsensitiveFile, createArchivedItemSwfSet, createAvailableItemRulesXml, createAvailableCollectibleRulesXml, applyOfflinePayment };",
    ].join("\n");
  }
  if (file.endsWith("/commandHandlers.ts")) {
    // The original get_world falls back to looking up an arbitrary save by number.
    code = code.replace(section(code, "          const savedNeighborUniverse", "\n        }"), "");
  }
  if (file.endsWith("/launcherHtml.ts")) {
    // Preserve the ExternalInterface bridge. Remove local save editing and external chrome.
    for (const [start, end] of [
      ["    <script>", "    <style>"],
      ["      #local_profile_settings {", "      #footer {"],
      ['      <div id="wcrm_cbar">', '      <div id="tab-bar"'],
      ['      <details id="local_profile_settings">', '      <div id="footer">'],
      ["      function setLocalProfileStatus", "      function getAbsoluteLocalUrl"],
      ["      function getLocalProfileSettingsVisible", "      function bindTabHover"],
      ["      window.getLocalProfileSettingsVisible", "      document.getElementById"],
      ["      setLocalProfileSettingsVisible(getLocalProfileSettingsVisible());", "      setInterval("],
    ]) code = code.replace(section(code, start, end), "");
    code = code.replace(section(code, '        <div id="links">', '        <div id="copyright">'), `
        <p>\${localUserName} &middot; \${localCityName} &middot; <button id="reset-save" type="button">Reset Game Save</button></p>
        <script>
          document.getElementById("reset-save").addEventListener("click", async function () {
            if (!confirm("Permanently delete your city and start over?")) return;
            document.getElementById("flash").remove();
            try {
              const response = await fetch("/_fa/reset", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ confirm: "RESET" })
              });
              if (!response.ok) throw new Error();
            } catch {
              alert("Reset could not be confirmed. Reloading your city.");
            }
            window.location.reload();
          });
        </script>
    `);
    // The object parameter takes precedence over Ruffle's display-aware
    // setting. Native Flash already defaults to high.
    code = code.replace('<param name="quality" value="high" />', "")
      .replace("data: options.assetsBaseUrl", 'data: options.appUrl + "/mcity/0.501/Datas/"')
      .replace('name="allowScriptAccess" value="always"', 'name="allowScriptAccess" value="sameDomain"');
  }
  // Numeric 1 is a SWF-local profile slot, never a persistence key.
  return code.replaceAll("DEFAULT_USER_ID", "LOCAL_PROFILE_ID")
    .replace(/export const DEFAULT_USER_EXT_ID = .*?;/, "")
    .replace("  DEFAULT_USER_EXT_ID,", "")
    .replaceAll('userExtId = DEFAULT_USER_EXT_ID', 'userExtId: string')
    .replaceAll(/__dirname,\s*"\.\.\/\.\.\/\.\.\/\.\.\/assets\/dchoc1-a\.akamaihd\.net\/0\.501\/mcity\/Datas\//g,
      'process.env.FA_MCITY_ASSETS || "/assets", "mcity/0.501/Datas/');
}

if (import.meta.main) {
  if (!process.argv[2] || process.argv[3] !== pin) throw new Error("Expected output directory and full upstream pin");
  build(resolve(process.argv[2]));
}
