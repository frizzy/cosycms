-- A translation remembers a fingerprint of the original's text as it was when the translation was made or last marked up to date,
-- so it is only called outdated when that text changes (not on every save of the original). Older translations (null) keep the date rule.
ALTER TABLE `entries` ADD `basedHash` text;
