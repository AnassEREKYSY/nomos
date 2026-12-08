-- Single-use links sent by email: verifying an address, unlocking a locked account. Only a hash of each token
-- is stored, so a copy of the table can't be used to verify or unlock anything.
CREATE TABLE "email_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "purpose" text NOT NULL,
  -- The address the link was sent to: using it checks the account still has that address.
  "email" citext NOT NULL,
  "token_hash" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "email_tokens_purpose_ck" CHECK ("purpose" IN ('verify', 'unlock')),
  CONSTRAINT "email_tokens_token_hash_uq" UNIQUE ("token_hash")
);
--> statement-breakpoint
CREATE INDEX "email_tokens_user_idx" ON "email_tokens" ("user_id", "purpose", "created_at" DESC);
--> statement-breakpoint
-- Not tenant data: like sessions, these exist before any company does. Never deleted by the app.
GRANT SELECT, INSERT, UPDATE ON "email_tokens" TO nomos_app;
