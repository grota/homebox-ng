-- Re-key the search index so each row's rowid is its item id. FTS5 can only look a
-- row up by rowid, and `reindexItem` now deletes by it.
CREATE TABLE `items_fts_rekey` AS SELECT * FROM `items_fts`;--> statement-breakpoint
DELETE FROM `items_fts`;--> statement-breakpoint
INSERT INTO `items_fts` (rowid, item_id, name, description, tags, custom_fields, type_name, location_path)
SELECT CAST(item_id AS INTEGER), CAST(item_id AS INTEGER), name, description, tags, custom_fields, type_name, location_path
FROM `items_fts_rekey` GROUP BY item_id;--> statement-breakpoint
DROP TABLE `items_fts_rekey`;
