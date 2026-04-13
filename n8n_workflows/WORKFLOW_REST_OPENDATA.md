# REST / OpenData n8n workflow (outline)

1. Webhook POST `rest-ingest` or `opendata-ingest`.
2. HTTP Request GET `{{$json.endpoint}}` with optional auth headers from `{{$json.auth_config}}`.
3. Code node: apply `{{$json.output_mapping}}` to normalize `{ title, body, url }`.
4. For each item: POST `http://api:8000/api/webhooks/ingest-complete` with `X-Ingest-Secret` and JSON body including `connector_id`.
