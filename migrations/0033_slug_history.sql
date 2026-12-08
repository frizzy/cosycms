-- The addresses a published entry used to have, so the delivery API can redirect old links to the new one.
CREATE TABLE `slug_history` (
	`collection` text NOT NULL,
	`locale` text DEFAULT '' NOT NULL,
	`slug` text NOT NULL,
	`entryId` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`collection`, `locale`, `slug`)
);--> statement-breakpoint
CREATE INDEX `slug_history_entry` ON `slug_history` (`entryId`);
