-- How much each person used each language model, per day: calls and tokens (what the provider reported, or an estimate when it didn't).
CREATE TABLE `ai_usage` (
	`day` text NOT NULL,
	`email` text NOT NULL,
	`connection` text NOT NULL,
	`model` text NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`tokensIn` integer DEFAULT 0 NOT NULL,
	`tokensOut` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `email`, `connection`, `model`)
);
