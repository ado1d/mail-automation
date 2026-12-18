-- Backfill attachment summaries from the stored attachment JSON for rows that
-- predate the summary column. The list endpoints read the summary column, so
-- without this older attachment-bearing messages would show no attachments.
UPDATE messages
SET attachment_summaries = (
  SELECT json_agg(
    json_build_object(
      'filename', item->>'filename',
      'mimeType', item->>'mimeType',
      'size', (item->>'size')::int
    )
  )::text
  FROM jsonb_array_elements(attachments::jsonb) AS item
)
WHERE attachments IS NOT NULL
  AND attachments <> '[]'
  AND (attachment_summaries IS NULL OR attachment_summaries = '[]');