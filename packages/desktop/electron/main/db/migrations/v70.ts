import type { Database } from 'better-sqlite3'

// The tags' lineage trigger for a new Extends link, made again without an
// alias on the table it updates (backlog #2059). SQLite checks the whole
// schema again at every `ALTER TABLE … DROP COLUMN` and `… RENAME COLUMN`,
// and that check can't resolve the columns of an aliased `UPDATE` inside a
// trigger: v52's `UPDATE tag_lineage AS k … WHERE k.tag_id …` made it fail
// with "no such column: k.tag_id", so a later migration that dropped or
// renamed a column of any table would have failed on every kept index.
//
// The trigger does what v52's did, statement for statement: the outer row
// is named by its table, as the lineage's other triggers name theirs, and
// the subqueries keep their own aliases, so `tag_lineage.` means that row.
export function v70(db: Database): void {
  db.exec(`
    DROP TRIGGER tag_lineage_extends_insert;
    CREATE TRIGGER tag_lineage_extends_insert AFTER INSERT ON tag_extends
      WHEN NEW.tag_id IS NOT NEW.parent_id
       AND EXISTS (SELECT 1 FROM tag_lineage k WHERE k.tag_id = NEW.tag_id AND k.ancestor_id = NEW.tag_id)
       AND EXISTS (SELECT 1 FROM tag_lineage k WHERE k.tag_id = NEW.parent_id AND k.ancestor_id = NEW.parent_id) BEGIN
      UPDATE tag_lineage SET depth = (SELECT d.depth + 1 + a.depth FROM tag_lineage d, tag_lineage a
                                       WHERE d.tag_id = tag_lineage.tag_id AND d.ancestor_id = NEW.tag_id
                                         AND a.tag_id = NEW.parent_id AND a.ancestor_id = tag_lineage.ancestor_id)
       WHERE tag_lineage.tag_id IN (SELECT d.tag_id FROM tag_lineage d WHERE d.ancestor_id = NEW.tag_id)
         AND tag_lineage.ancestor_id IN (SELECT a.ancestor_id FROM tag_lineage a WHERE a.tag_id = NEW.parent_id)
         AND tag_lineage.depth > (SELECT d.depth + 1 + a.depth FROM tag_lineage d, tag_lineage a
                                   WHERE d.tag_id = tag_lineage.tag_id AND d.ancestor_id = NEW.tag_id
                                     AND a.tag_id = NEW.parent_id AND a.ancestor_id = tag_lineage.ancestor_id);
      INSERT INTO tag_lineage (tag_id, ancestor_id, tag, ancestor, depth)
        SELECT d.tag_id, a.ancestor_id, d.tag, a.ancestor, d.depth + 1 + a.depth
          FROM tag_lineage d JOIN tag_lineage a ON a.tag_id = NEW.parent_id
         WHERE d.ancestor_id = NEW.tag_id
           AND NOT EXISTS (SELECT 1 FROM tag_lineage k WHERE k.tag_id = d.tag_id AND k.ancestor_id = a.ancestor_id);
      DELETE FROM effective_tag_properties WHERE tag IN (SELECT k.tag FROM tag_lineage k WHERE k.ancestor_id = NEW.tag_id);
      INSERT INTO effective_tag_properties (tag, property_id, required, depth)
        SELECT l.tag AS tag, tp.property_id AS property_id, MAX(tp.required) AS required, l.depth AS depth
          FROM tag_lineage l CROSS JOIN tag_properties tp ON tp.tag = l.ancestor
         WHERE l.tag IN (SELECT k.tag FROM tag_lineage k WHERE k.ancestor_id = NEW.tag_id)
           AND l.depth = (SELECT MIN(l2.depth) FROM tag_lineage l2 CROSS JOIN tag_properties tp2 ON tp2.tag = l2.ancestor
                           WHERE l2.tag = l.tag AND tp2.property_id = tp.property_id)
         GROUP BY l.tag, tp.property_id;
    END;
  `)
}
