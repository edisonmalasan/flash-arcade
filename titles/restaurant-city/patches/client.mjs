import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Run in the pinned client checkout. Keep loader and all RPCs on the Title
// origin. Only a single DNS label is permitted to the left of ".play.".
export function patchEngine(source, domain) {
  if (!domain || domain.length > 240 || !domain.split(".").every(
    label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
  )) throw new Error("Expected a lowercase FA_DOMAIN hostname");

  const start = source.indexOf("      /**\n       * RC Reborn domain lock.");
  const end = source.indexOf("      private function showDomainBlocked()", start);
  const server = "            rewriteServerHost(flashVars);";
  if (start < 0 || end < start || !source.slice(start, end).includes('"rc-reborn.uk"') ||
      !source.includes(server)) throw new Error("Expected Engine.as at 598313b");

  const check = [
    "      private static function isDomainAllowed() : Boolean",
    "      {",
    ...(domain === "localhost" ? [
      '         return /^http:\\/\\/restaurant-city\\.play\\.localhost(?::[0-9]{1,5})?\\//i.test(instance.loaderInfo.url);',
    ] : [
    '         var origin:Array = instance.loaderInfo.url.match(/^https:\\/\\/([a-z0-9.-]+)(?::443)?\\//i);',
    "         if(origin == null) return false;",
    "         var host:String = String(origin[1]).toLowerCase();",
    '         var suffix:String = ".play.' + domain + '";',
    "         var label:String = host.substring(0,host.length - suffix.length);",
    "         return host == label + suffix && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);",
    ]),
    "      }", "",
  ].join("\n");
  const tab = [
    server,
    "            var tab:String = String(loaderInfo.parameters.fa_tab);",
    "            if(!/^[a-f0-9]{32}$/.test(tab)) return;",
    '            for each(var key:String in ["pf_url","pf_feed_list","pf_purchase_base"])',
    "            {",
    '               flashVars[key] = String(flashVars[key]).replace(/\\/g\\/(rpc|billing|fbfeed)\\//,"/g/$1/" + tab + "/");',
    "            }",
  ].join("\n");
  return (source.slice(0, start) + check + source.slice(end))
    .replace(server, () => tab)
    .replace(/^\s*\/\/ RC Reborn domain lock:.*\n.*\n.*\n/m, "\n")
    .replace(/_loc1_\.text = "Restaurant City Reborn is only available.*;/,
      '_loc1_.text = "Launch Restaurant City from Flash Arcade.";');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = resolve("scripts/com/playfish/games/cooking/Engine.as");
  writeFileSync(file, patchEngine(readFileSync(file, "utf8").replaceAll("\r\n", "\n"), process.env.FA_DOMAIN));
}
