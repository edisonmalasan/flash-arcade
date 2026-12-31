// Run from Database/Laragon/ninjasage in the pinned, sparse source stage.
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";

function edit(path, ...changes) {
  let source = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  for (const [pattern, replacement] of changes) {
    const next = source.replace(pattern, replacement);
    if (source === next) throw new Error("Upstream drift in " + path + " at " + pattern);
    source = next;
  }
  writeFileSync(path, source);
}
function overlay(file, destination) {
  copyFileSync(new URL(file, import.meta.url), destination + "/" + file);
}

overlay("Gateway.php", "app/Http/Middleware");
overlay("AmfPolicy.php", "app/Http/Controllers");
overlay("2026_12_30_000001_flash_arcade.php", "database/migrations");
overlay("2026_12_30_000002_seed_catalog.php", "database/migrations");
overlay("2026_12_30_000003_grant_receipts.php", "database/migrations");
edit("bootstrap/app.php", ["$middleware->validateCsrfTokens", String.raw`$middleware->prepend(\App\Http\Middleware\Gateway::class);
        $middleware->validateCsrfTokens`]);
edit("bootstrap/providers.php", [/^.*AdminPanelProvider.*\n/m, ""]);
edit("routes/web.php", [ /Route::get\('\/'[\s\S]*?\/\/ AMF Gateway Routes/, "// AMF Gateway Routes" ],
  [/\/\/ Enemy SWF[\s\S]*?\/\/ Clan API Routes/, "// Clan API Routes"],
  [/\/\/ Root-level[\s\S]*$/, ""]);
edit("app/Models/User.php", [/^use Filament.*\n/gm, ""], [" implements FilamentUser", ""],
  [/    \/\*\*\n     \* Determine if the user[\s\S]*$/, "}\n"],
  ["'remember_token',", "'remember_token', 'session_key', 'fa_player', 'fa_session', 'fa_friends',"]);
edit("app/Models/Character.php", ["'user_id',", "'user_id', 'fa_slot',"]);
edit("database/seeders/DatabaseSeeder.php", [/^.*AdminUserSeeder.*\n/m, ""]);
// TRUNCATE implicitly commits MySQL's catalog migration transaction.
edit("database/seeders/GameEventSeeder.php", ["GameEvent::truncate();", "GameEvent::query()->delete();"]);
// Both 2026-02-27 gacha migrations insert events with no image_url.
edit("database/migrations/2026_01_01_000004_create_game_data_table.php",
  ["string('image_url');", "string('image_url')->default('');"]);

// Drop Filament, development packages and Composer hooks. Resolve the
// remaining Laravel 12 dependencies with the actual target PHP 8.2 CLI.
const composer = JSON.parse(readFileSync("composer.json"));
composer.require = { php: "^8.2", "laravel/framework": "^12.0" };
delete composer["require-dev"];
delete composer.scripts;
delete composer.config.audit;
writeFileSync("composer.json", JSON.stringify(composer, null, 2));

for (const system of ["Clan", "Crew"]) {
  edit("app/Http/Middleware/" + system + "AuthMiddleware.php",
    ["if (!$authToken) {", "if (!$authToken || (int) $authToken->user_id !== (int) $request->attributes->get('fa_user')->id) {"],
    ["$request->attributes->set('char_id'", "Gateway::owned($authToken->character_id);\n        $request->attributes->set('char_id'"]);
}
edit("app/Http/Controllers/AmfController.php",
  [/        Log::info\("AMF Call:[\s\S]*?(?=            return \[\n                'target'   =>)/, `        try {
            $result = $this->dispatchService($target, $data);
`],
  ["} catch (\\Throwable $e) {", "} catch (\\Symfony\\Component\\HttpKernel\\Exception\\HttpExceptionInterface $e) {\n            throw $e;\n        } catch (\\Throwable $e) {"],
  ["$parts = explode", String.raw`abort_unless(is_string($target) && preg_match('/^[a-zA-Z][a-zA-Z0-9]*\.[a-zA-Z][a-zA-Z0-9]*$/D', $target), 403);
        $parts = explode`],
  [/        if \(!class_exists\(\$fullClassName\)\) \{[\s\S]*?(?=        \$serviceInstance)/, "        abort_unless(class_exists($fullClassName), 403);\n"],
  ["return call_user_func_array([$serviceInstance, $methodName], $args);", "return AmfPolicy::dispatch($serviceInstance, $method, $args);"],
  [/    private function validateSessionKey[\s\S]*?(?=    private function normalizeArgsForMethod)/, ""],
  [/    private function unwrapSingleArgArray[\s\S]*?(?=    private function normalizeAmf3Data)/, ""],
  ["$message = $target . ' failed: ' . $e->getMessage();", "$message = 'Service failed';"]);

const amf = "app/Services/Amf/";
// CharacterDataService eager-loads the account. Only users has a token balance.
edit(amf + "SystemLoginService/CharacterDataService.php",
  ["'tokens' => $char->tokens,", "'tokens' => $char->user->tokens,"],
  // Load the inventory once per call, retaining duplicate stacks and native
  // wire formats. Never share a snapshot between bodies of an AMF batch.
  ["// Fetch Recruits", `$inventory = [];
        $items = CharacterItem::where('character_id', $charId)
            ->orderBy('id')->toBase()->get(['category', 'item_id', 'quantity']);
        foreach ($items as $item) {
            $inventory[$item->category][] = in_array($item->category, ['hair', 'animation'], true)
                ? $item->item_id : $item->item_id . ':' . $item->quantity;
        }

        // Fetch Recruits`],
  [/\$this->getItemsString\(\$charId, ('\w+')\)/g, "implode(',', $inventory[$1] ?? [])"],
  ["$this->getAnimationsString($charId)", "implode(',', $inventory['animation'] ?? [])"],
  ["$this->getSkillsString($charId)", "CharacterSkill::where('character_id', $charId)->toBase()->pluck('skill_id')->implode(',')"],
  [/    private function getItemsString[\s\S]*?(?=    private function getAnnouncements)/, ""],
  [/    private function getSkillsString[\s\S]*?(?=    private function fixTalentSlots)/, ""]);
edit(amf + "SystemLoginService/LoginService.php",
  [/        Log::info[\s\S]*?(?=        \$events = )/, "        $user = request()->attributes->get('fa_user');\n"],
  [/\$sessionKey = bin2hex.*\n/, "$sessionKey = $user->session_key;\n"],
  [/        \$user->session_key = [\s\S]*?\$user->save\(\);/, ""],
  [/    private function decryptPassword[\s\S]*$/, "}\n"]);
edit(amf + "SystemLoginService/VersionService.php",
  [/        \$cdn = .*;/, "        $urls = json_decode(getenv('FA_ENDPOINTS'), true, flags: JSON_THROW_ON_ERROR);\n        abort_unless(isset($urls['cdn'], $urls['pvp_socket'], $urls['chat_socket']), 503);"],
  [/            'cdn' => \$cdn,[\s\S]*?(?=            '_rm')/, "            ...$urls,\n"]);
edit(amf + "CharacterService/RegistrationService.php",
  ["$characterCount = Character::where('user_id', $accountId)->count();", `// Gateway holds the owning users row lock through the entire AMF batch.
        $used = Character::where('user_id', $accountId)->pluck('fa_slot')->all();
        $characterCount = count($used);`],
  ["'user_id' => $accountId,", "'user_id' => $accountId,\n                'fa_slot' => min(array_diff(range(1, 6), $used)),"],
  [/        } catch \(\\Exception \$e\) \{[\s\S]*$/, "        } catch (\\Exception $e) {\n            abort(422, 'Character creation failed');\n        }\n    }\n}\n"]);

// Retain public opponent appearance and battle stats, suppress private balances.
edit(amf + "CharacterService/InfoService.php",
  [/'character_(gold|tp|xp|ss)' => \$char->\w+/g, "'character_$1' => 0"]);

mkdirSync("adapter", { recursive: true });
mkdirSync("patches", { recursive: true });
overlay("realtime.mjs", "patches");
copyFileSync(new URL("../adapter/identity.mjs", import.meta.url), "adapter/identity.mjs");
const guard = `const fa = require('../patches/realtime.mjs');
const db = require('./src/db');
fa.secureEngine(io, db);
`;
for (const server of ["pvp-server", "chat-server"]) {
  edit(server + "/index.js", ["  if (req.url === '/health') {",
    "  if (req.url === '/_fa/internal/evict') return fa.evict(io, req, res);\n  if (req.url === '/health') {"]);
}
// A forced Admin Grant disconnect must never count as a ranked forfeit.
edit("pvp-server/src/battle/Battle.js", ["      // Disconnected participant loses", `      if (socket.fa?.grantRevoked) {
        this.running = false;
        this._stopTurnTimer();
        this._stopAnimationTimer();
        this._broadcastParticipants('Notification.disconnect', 'Match cancelled. No ranking change.');
        this._broadcastSpectators('Notification.disconnect', 'Match cancelled.');
        this.onEnd?.(this);
        return;
      }
      // Disconnected participant loses`]);
edit("pvp-server/index.js", ["const pvp = io.of('/pvp');", guard + "const pvp = io.of('/pvp');\nfa.secureNamespace(pvp, db);"]);
edit("chat-server/index.js",
  [/const policyServer = [\s\S]*?(?=\/\/ Namespace references)/, ""],
  ["messageStore.init()\n  .then", guard + "for (const name of ['/global-chat', '/clan-chat']) fa.secureNamespace(io.of(name), db);\nmessageStore.init()\n  .then"]);
edit("pvp-server/src/RoomManager.js",
  ["password:         data.password || '',", "password:         data.password || '',\n      friendsOnly:      !!(data.private || settings.private || ['friend', 'private'].includes(settings.mode)),"],
  [/    if \(room\.password && room\.password !== \(data\.password \|\| ''\)\) \{/g,
    "    if (!require('../../patches/realtime.mjs').canJoin(room, socket)) return socket.emit('Notification.flash', 'Friends only');\n$&"]);
