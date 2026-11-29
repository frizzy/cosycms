DROP INDEX `entries_path`;--> statement-breakpoint
ALTER TABLE `entries` ADD `locale` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `entries` ADD `translationGroup` text;--> statement-breakpoint
CREATE INDEX `entries_group` ON `entries` (`translationGroup`);--> statement-breakpoint
CREATE UNIQUE INDEX `entries_path` ON `entries` (`collection`,`locale`,`slug`);