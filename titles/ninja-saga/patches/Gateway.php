<?php

namespace App\Http\Middleware;

use App\Models\Character;
use App\Models\User;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\DB;

final class Gateway
{
    public function handle(Request $request, Closure $next)
    {
        if ($request->is('up') && $request->isMethod('GET')) {
            return $next($request);
        }
        abort_unless($request->isMethod('POST') && $request->is('amf', 'gateway.php', 'clan/*', 'crew/*'), 404);
        $read = static fn ($name) => trim((string) $request->header("X-FA-$name"));
        $player = $read('Player-Id');
        $session = $read('Session-Id');
        $slug = $read('Title-Slug');
        $role = $read('Player-Role');
        $time = $read('Timestamp');
        $friends = $read('Friend-Ids');
        $secret = getenv('FA_GATEWAY_HMAC_SECRET');
        abort_unless($secret && $player && $session && $read('Player-Name'), 401);
        abort_unless($slug === 'ninja-saga' && in_array($role, ['Player', 'Moderator', 'Admin'], true), 403);
        abort_unless(ctype_digit($time) && abs(time() - (int) $time) <= 300, 403);
        $payload = implode('.', [$time, $slug, $player, $session, $role, $friends]);
        abort_unless(hash_equals(hash_hmac('sha256', $payload, $secret), strtolower($read('Signature'))), 403);

        return DB::transaction(function () use ($request, $next, $player, $session, $friends) {
            $user = User::where('fa_player', $player)->where('fa_session', hash('sha256', $session))
                ->lockForUpdate()->first();
            abort_unless($user, 403);
            $request->attributes->set('fa_user', $user);
            $request->attributes->set('fa_friends', array_diff(explode(',', $friends), ['', $player]));
            if ($request->is('clan/*', 'crew/*')) {
                // character_id on swap-master is a *target*, char_id is the actor.
                if ($request->has('char_id') || $request->is('*/auth/login')) {
                    self::owned($request->input('char_id'));
                }
                $request->merge([
                    'session_key' => $user->session_key, 'user_id' => $user->id,
                    'account_id' => $user->id, 'uid' => $user->id,
                ]);
            }
            // Laravel can render an exception inside the middleware pipeline.
            // Propagate error responses through DB::transaction to roll back.
            $response = $next($request);
            if ($response->getStatusCode() >= 400) throw new HttpResponseException($response);
            return $response;
        });
    }

    public static function owned(mixed $id): int
    {
        abort_unless(is_numeric($id) && ctype_digit((string) $id) && (int) $id > 0, 403);
        $uid = request()->attributes->get('fa_user')->id;
        abort_unless(Character::where('user_id', $uid)->whereKey((int) $id)->exists(), 403);
        return (int) $id;
    }
}
