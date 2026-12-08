-- Two more kinds of email link:
-- - change_email: confirms a new address. The account keeps its current address until the link sent to the new
--   one is used, so a borrowed session can't move the account to someone else's inbox.
-- - reset: sets a new password from the sign-in page ("Forgot password?"), and signs out every session.
ALTER TABLE "email_tokens" DROP CONSTRAINT "email_tokens_purpose_ck";
--> statement-breakpoint
ALTER TABLE "email_tokens" ADD CONSTRAINT "email_tokens_purpose_ck" CHECK ("purpose" IN ('verify', 'unlock', 'change_email', 'reset'));
