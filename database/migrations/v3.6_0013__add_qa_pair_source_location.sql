ALTER TABLE "qa_pairs"
  ADD COLUMN "source_document_public_id" varchar(16),
  ADD COLUMN "source_sheet_public_id" varchar(16),
  ADD COLUMN "source_row" integer;

ALTER TABLE "qa_pairs"
  ADD CONSTRAINT "ck_qa_pairs_source_location" CHECK (
    ("source_sheet_public_id" IS NULL OR "source_document_public_id" IS NOT NULL)
    AND ("source_row" IS NULL OR "source_row" > 0)
  );

CREATE INDEX "idx_qa_pairs_source_document"
  ON "qa_pairs" ("namespace_id", "source_document_public_id");
