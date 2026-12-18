-- Backfill attachment summaries from the stored attachment JSON for rows that
-- predate the summary column (see the PostgreSQL migration).
UPDATE messages
SET attachment_summaries = (
  SELECT json_group_array(
    json_object(
      'filename', json_extract(value.value, '$.filename'),
      'mimeType', json_extract(value.value, '$.mimeType'),
      'size', json_extract(value.value, '$.size')
    )
  )
  FROM json_each(attachments) AS value
)
WHERE attachments IS NOT NULL
  AND attachments <> '[]'
  AND (attachment_summaries IS NULL OR attachment_summaries = '[]');