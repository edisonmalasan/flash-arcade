<?php

namespace App\Http\Controllers;

use App\Http\Middleware\Gateway;
use App\Models\Character;
use App\Models\CharacterFriend;
use App\Models\CharacterRecruit;
use App\Models\FriendRequest;
use App\Models\Npc;
use App\Models\User;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use ReflectionMethod;

final class AmfPolicy
{
    // Run after SabreAMF decoding and the controller's argument unwrapping,
    // for every body in a batch. Never search for "any owned integer".
    public static function dispatch(object $service, ReflectionMethod $method, array $args)
    {
        $user = request()->attributes->get('fa_user');
        $name = $method->getName();
        $class = $method->getDeclaringClass()->getShortName();
        abort_unless($method->isPublic() && !$method->isStatic() && array_is_list($args), 403);
        abort_if(str_starts_with($name, '_') || in_array($class, ['GameService', 'RewardGrantService'], true), 403);
        abort_if(in_array($name, ['registerUser', 'addItems', 'toggleEmblem', 'setCharInfo', 'learnSkill'], true), 403);

        if ($class === 'SystemLoginService') {
            if ($name === 'checkVersion') return $service->checkVersion($args[0] ?? '');
            if ($name === 'loginUser') {
                // Only echo the client's handshake nonce. No password or username is read.
                return $service->loginUser('', '', '', '', '', $args[5] ?? '', '', '', 0);
            }
            if ($name === 'getAllCharacters') return $service->getAllCharacters($user->id, $user->session_key);
        }
        if ($class === 'CharacterService' && $name === 'characterRegister') {
            $params = $args[0] ?? null;
            abort_unless(is_array($params) && array_is_list($params) && count($params) === 7, 400);
            $params[0] = $user->id;
            $params[1] = $user->session_key;
            return $service->characterRegister($params);
        }

        $actor = null;
        $friend = null;
        foreach ($method->getParameters() as $index => $param) {
            switch (strtolower($param->getName())) {
                case 'charid':
                case 'charidorparams':
                    $actor = $args[$index] = Gateway::owned($args[$index] ?? null);
                    break;
                case 'sessionkey':
                    $args[$index] = $user->session_key;
                    break;
                case 'accountid':
                case 'userid':
                case 'uid':
                    $args[$index] = $user->id;
                    break;
                case 'params':
                    $params = $args[$index] ?? [];
                    if ($class === 'EventsService' && !$params) return $service->$name(...$args);
                    abort_unless(is_array($params) && array_is_list($params), 400);
                    $actor = $params[0] = Gateway::owned($params[0] ?? null);
                    $params[1] = $user->session_key;
                    $args[$index] = $params;
                    break;
                case 'friendid':
                    $friend = $args[$index] ?? null;
                    abort_unless(is_numeric($friend) && ctype_digit((string) $friend), 403);
                    break;
            }
        }
        abort_unless($actor && array_is_list($args), 403);
        if ($name === 'executeService') {
            abort_unless(is_string($args[0]) && preg_match('/^[a-zA-Z][a-zA-Z0-9]+$/D', $args[0]), 403);
            abort_if(in_array(strtolower($args[0]), ['grantpet', 'acceptfriendrequest'], true), 403);
        }
        if ($class === 'CharacterService' && $name === 'deleteCharacter') {
            foreach (['clans', 'crews'] as $table) {
                abort_if(DB::table($table)->where('master_id', $actor)->exists(), 409);
            }
            foreach (['clan_members', 'clan_requests', 'clan_auth_tokens', 'character_recruits', 'giveaway_participants'] as $table) {
                DB::table($table)->where('character_id', $actor)->delete();
            }
            Character::whereKey($actor)->where('user_id', $user->id)->delete();
            return ['status' => 1];
        }
        if ($class === 'FriendService' || ($class === 'CharacterService' &&
            in_array($name, ['getInfo', 'getMissionRoomData', 'recruitTeammate'], true))) {
            $ids = self::project($actor);
            if ($friend !== null) abort_unless(in_array((int) $friend, $ids, true), 403);
            if ($name === 'recruitTeammate') {
                $target = $args[2] ?? '';
                abort_unless(is_scalar($target), 403);
                if (!Npc::where('npc_id', $target)->exists()) {
                    abort_unless(preg_match('/^(?:char_)?([1-9][0-9]*)$/D', (string) $target, $match)
                        && in_array((int) $match[1], $ids, true), 403);
                    $args[2] = 'char_'.$match[1];
                }
            }
            if ($name === 'endBerantem') {
                $target = Cache::get("friend_battle_$actor")['friend_id'] ?? null;
                abort_unless(in_array($target, $ids, true), 403);
            }
            if ($name === 'addFriend') {
                FriendRequest::firstOrCreate(['character_id' => $friend, 'requester_id' => $actor]);
                return ['status' => 1, 'result' => 'Friend request sent.'];
            }
            if (in_array($name, ['acceptFriend', 'acceptAll', 'removeAll'], true)) {
                $query = FriendRequest::where('character_id', $actor);
                if ($friend !== null) $query->where('requester_id', $friend);
                $query->delete();
                return ['status' => 1];
            }
            if ($name === 'getRecommendations') {
                return ['status' => 1, 'recommendations' => [], 'page' => ['current' => 1, 'total' => 1]];
            }
            if (in_array($name, ['unfriendAll', 'removeFriend'], true)) {
                return ['status' => 2, 'result' => 'Manage Friends in Flash Arcade.'];
            }
        }
        return $service->$name(...$args);
    }

    private static function project(int $actor): array
    {
        $owners = User::whereIn('fa_player', request()->attributes->get('fa_friends'))->select('id');
        $ids = Character::whereIn('user_id', $owners)->pluck('id')->map(fn ($id) => (int) $id)->all();
        CharacterFriend::where('character_id', $actor)->whereNotIn('friend_id', $ids)->delete();
        FriendRequest::where('character_id', $actor)->whereNotIn('requester_id', $ids)->delete();
        CharacterRecruit::where('character_id', $actor)->where('recruit_id', 'like', 'char\_%')
            ->whereNotIn('recruit_id', array_map(fn ($id) => "char_$id", $ids))->delete();
        // The gateway holds the actor's user lock. Keep existing rows (including
        // favorites) and add only the missing links, without a query per Friend.
        if ($ids) {
            $existing = CharacterFriend::where('character_id', $actor)->pluck('friend_id')->all();
            $now = now();
            foreach (array_chunk(array_diff($ids, $existing), 500) as $missing) {
                CharacterFriend::insert(array_map(static fn ($id) => [
                    'character_id' => $actor, 'friend_id' => $id,
                    'created_at' => $now, 'updated_at' => $now,
                ], $missing));
            }
        }
        return $ids;
    }
}
