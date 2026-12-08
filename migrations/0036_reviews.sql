-- A request for someone to look at an entry (one open request per entry), and notifications that are for one person only.
CREATE TABLE `reviews` (
	`entryId` text PRIMARY KEY NOT NULL,
	`requestedBy` text NOT NULL,
	`reviewer` text,
	`note` text,
	`at` integer NOT NULL
);--> statement-breakpoint
ALTER TABLE `notifications` ADD `forEmail` text;
