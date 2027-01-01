-- Bump content.version when previewUntil changes, or when a previewed/scheduled entry's draft changes,
-- so the delivery API preview cache and ETags stay fresh.
DROP TRIGGER IF EXISTS `content_v_entries_u`;--> statement-breakpoint
CREATE TRIGGER `content_v_entries_u` AFTER UPDATE OF `live`, `status`, `publishAt`, `previewUntil`, `locale`, `translationGroup`, `data`, `slug` ON `entries`
WHEN OLD.`live` IS NOT NEW.`live`
  OR OLD.`status` IS NOT NEW.`status`
  OR OLD.`publishAt` IS NOT NEW.`publishAt`
  OR OLD.`previewUntil` IS NOT NEW.`previewUntil`
  OR OLD.`locale` IS NOT NEW.`locale`
  OR OLD.`translationGroup` IS NOT NEW.`translationGroup`
  OR ((OLD.`previewUntil` IS NOT NULL OR NEW.`previewUntil` IS NOT NULL OR OLD.`publishAt` IS NOT NULL OR NEW.`publishAt` IS NOT NULL) AND (OLD.`data` IS NOT NEW.`data` OR OLD.`slug` IS NOT NEW.`slug`))
BEGIN
  UPDATE `settings` SET `value` = CAST(`value` AS INTEGER) + 1 WHERE `key` = 'content.version';
END;
