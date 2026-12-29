<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        // The Title starts with a dedicated, empty database.
        Schema::table('users', function (Blueprint $table) {
            $table->string('fa_player', 64)->nullable()->unique();
            $table->char('fa_session', 64)->nullable()->unique();
            $table->text('fa_friends')->nullable();
        });
        DB::statement("CREATE TABLE fa_launches (session_hash CHAR(64) PRIMARY KEY)");
        DB::statement("ALTER TABLE characters ADD fa_slot TINYINT NOT NULL CHECK (fa_slot BETWEEN 1 AND 6)");
        DB::statement("CREATE UNIQUE INDEX fa_owner_slot ON characters (user_id, fa_slot)");
    }

    public function down(): void
    {
        Schema::dropIfExists('fa_launches');
        Schema::table('characters', function (Blueprint $table) {
            $table->dropUnique('fa_owner_slot');
            $table->dropColumn('fa_slot');
        });
        Schema::table('users', function (Blueprint $table) {
            $table->dropUnique(['fa_player']);
            $table->dropUnique(['fa_session']);
            $table->dropColumn(['fa_player', 'fa_session', 'fa_friends']);
        });
    }
};
