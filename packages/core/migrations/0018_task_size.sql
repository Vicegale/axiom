-- Axiom 0018: an optional task size (docs/spec/01-tracker.md, Tasks; 05, "Tasks").

ALTER TABLE task ADD COLUMN size TEXT CHECK (size IS NULL OR size IN ('XS', 'S', 'M', 'L', 'XL'));
