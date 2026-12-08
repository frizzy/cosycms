-- Counters for rate limits (failed sign-ins, language-model calls): a count per key within a time window.
CREATE TABLE `rate_limit` (
	`key` text PRIMARY KEY NOT NULL,
	`start` integer NOT NULL,
	`count` integer NOT NULL
);
