-- Two-factor sign-in (Settings > Security). totpSecret is the authenticator secret, sealed with
-- SETTINGS_KEY (src/seal.ts); totpRecovery is a JSON array of SHA-256 hashes of the one-time
-- recovery codes. See src/totp.ts and the routes in src/auth.ts.
alter table users add column totpSecret text;
--> statement-breakpoint
alter table users add column totpEnabled integer not null default 0;
--> statement-breakpoint
alter table users add column totpRecovery text;