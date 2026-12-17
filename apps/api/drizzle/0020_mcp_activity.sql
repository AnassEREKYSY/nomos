-- What each connected AI app changed, for the "Connected AI apps" list on the profile page. Kept 90 days.
CREATE TABLE "mcp_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"summary" text NOT NULL,
	"path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_activity" ADD CONSTRAINT "mcp_activity_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_activity_grant_idx" ON "mcp_activity" USING btree ("grant_id","created_at");--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "mcp_activity" TO nomos_app;
