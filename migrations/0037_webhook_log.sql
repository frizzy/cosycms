-- Webhook deliveries: what was sent, and whether it got through. A failed one is retried a couple of times by the every-minute job.
CREATE TABLE `webhook_log` (
	`id` text PRIMARY KEY NOT NULL,
	`hookId` text NOT NULL,
	`host` text NOT NULL,
	`event` text NOT NULL,
	`at` integer NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`attempts` integer DEFAULT 1 NOT NULL,
	`nextAt` integer
);--> statement-breakpoint
CREATE INDEX `webhook_log_hook` ON `webhook_log` (`hookId`, `at`);--> statement-breakpoint
CREATE INDEX `webhook_log_retry` ON `webhook_log` (`status`, `nextAt`);
