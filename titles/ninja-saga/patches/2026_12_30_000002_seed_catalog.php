<?php

use Database\Seeders\DatabaseSeeder;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Artisan;

return new class extends Migration {
    public function up(): void
    {
        // The upstream game-data seeder clears catalog tables. Only invoke
        // it once on provision, never on ordinary container restarts.
        DB::transaction(function () {
            if (Artisan::call('db:seed', ['--class' => DatabaseSeeder::class, '--force' => true]) !== 0) {
                throw new RuntimeException('Catalog initialization failed');
            }
        });
    }
};
