-- Additive M3 migration for isolated ephemeral guest demo sessions
ALTER TABLE "public"."users"
  ADD COLUMN IF NOT EXISTS "is_demo" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "demo_expires_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "demo_ai_messages_used" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "users_is_demo_demo_expires_at_idx"
  ON "public"."users"("is_demo", "demo_expires_at");
