# PDF upload n8n workflow (outline)

1. Webhook POST `upload-ingest` with file path or binary metadata.
2. Read binary / extract PDF text (n8n PDF node).
3. Code: split into ~500 character segments.
4. Loop: POST each segment to `http://api:8000/api/webhooks/ingest-complete` with `X-Ingest-Secret`.
