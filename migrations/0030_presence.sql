-- Who has an entry open in the editor right now (a heartbeat every few seconds; rows go stale and are ignored, then swept).
CREATE TABLE `presence` (
	`entry` text NOT NULL,
	`email` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`entry`, `email`)
);
