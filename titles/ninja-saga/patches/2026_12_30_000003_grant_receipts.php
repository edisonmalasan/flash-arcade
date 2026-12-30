<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration {
    public function up(): void
    {
        // Deliberately independent of deletable slots and Game Save resets.
        DB::statement("CREATE TABLE fa_grant_receipts (
            grant_id CHAR(36) PRIMARY KEY,
            fingerprint CHAR(64) NOT NULL,
            before_balance INTEGER,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )");
    }

    public function down(): void
    {
        DB::statement("DROP TABLE fa_grant_receipts");
    }
};
