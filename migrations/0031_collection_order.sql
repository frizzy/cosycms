-- The order collections appear in the menu; existing ones keep their alphabetical order.
ALTER TABLE `collections` ADD `position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `collections` SET `position` = (SELECT COUNT(*) FROM `collections` AS o WHERE o.`label` < `collections`.`label` OR (o.`label` = `collections`.`label` AND o.`key` < `collections`.`key`));
