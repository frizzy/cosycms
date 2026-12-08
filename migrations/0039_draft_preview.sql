-- An entry can be put on the preview channel with its working draft (until this time), to see it on the real site before publishing.
ALTER TABLE `entries` ADD `previewUntil` integer;
