-- A collection can require an owner's approval before a member publishes; an approval is for one saved version of the draft (draftAt).
ALTER TABLE `collections` ADD `requireReview` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE `approvals` (
	`entryId` text PRIMARY KEY NOT NULL,
	`approvedBy` text NOT NULL,
	`draftAt` integer NOT NULL,
	`at` integer NOT NULL
);
