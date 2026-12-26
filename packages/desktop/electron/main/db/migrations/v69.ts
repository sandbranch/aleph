import type { Database } from 'better-sqlite3'

// The index marks each property a node holds two values or more of
// (backlog #1292). Since a property may hold several values (backlog #31),
// a formula reads such a property as a list, so its readers asked of every
// row whether the node held a second value: a count per row, in the row
// holders of a computed column and in a formula's slots. Over 100,000 rows
// that count took the row holders' statement from 66 ms to 190 ms.
//
// `several` on `block_properties` holds that fact, kept by triggers on
// `block_property_values` as a value is written, deleted or moved to
// another property, so the readers join it through a partial index and
// count nothing. The index keeps derived facts reads need fast this way
// already (the tags' lineage, the kept counts). The triggers stay on at a
// load, which then needs no fill of its own; a value written pays about
// 1 µs more. The fill below marks what an index of the version before holds.
export function v69(db: Database): void {
  db.exec(`
    ALTER TABLE block_properties ADD COLUMN several INTEGER NOT NULL DEFAULT 0;
    UPDATE block_properties SET several = 1 WHERE id IN (SELECT property_id FROM block_property_values GROUP BY property_id HAVING COUNT(*) > 1);
    CREATE INDEX idx_block_properties_several ON block_properties(block_id) WHERE several = 1;
    CREATE TRIGGER block_property_values_several_in AFTER INSERT ON block_property_values BEGIN
      UPDATE block_properties SET several = 1 WHERE id = NEW.property_id AND several = 0
        AND (SELECT COUNT(*) FROM (SELECT 1 FROM block_property_values WHERE property_id = NEW.property_id LIMIT 2)) = 2;
    END;
    CREATE TRIGGER block_property_values_several_out AFTER DELETE ON block_property_values BEGIN
      UPDATE block_properties SET several = 0 WHERE id = OLD.property_id AND several = 1
        AND (SELECT COUNT(*) FROM (SELECT 1 FROM block_property_values WHERE property_id = OLD.property_id LIMIT 2)) < 2;
    END;
    CREATE TRIGGER block_property_values_several_moved AFTER UPDATE OF property_id ON block_property_values
      WHEN OLD.property_id IS NOT NEW.property_id BEGIN
      UPDATE block_properties SET several = ((SELECT COUNT(*) FROM (SELECT 1 FROM block_property_values WHERE property_id = OLD.property_id LIMIT 2)) = 2) WHERE id = OLD.property_id;
      UPDATE block_properties SET several = ((SELECT COUNT(*) FROM (SELECT 1 FROM block_property_values WHERE property_id = NEW.property_id LIMIT 2)) = 2) WHERE id = NEW.property_id;
    END;
  `)
}
