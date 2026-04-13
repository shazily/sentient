# Scraper n8n workflow (outline)

1. Webhook POST `scraper-ingest`.
2. HTTP Request GET page HTML from `{{$json.endpoint}}`.
3. Code node: extract text using CSS selectors from `{{$json.scraper_config}}`.
4. Optional: call Ollama to clean HTML to readable text.
5. POST each chunk to `http://api:8000/api/webhooks/ingest-complete` with `X-Ingest-Secret`.
