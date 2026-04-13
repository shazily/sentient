"""Emit n8n import JSON (array of one workflow) for MVP RSS → existing n8n on Docker network mvp_default."""
from __future__ import annotations

import argparse
import json
import secrets
import string
import sys
import uuid


def build_workflow(
    *,
    secret: str,
    workflow_id: str | None,
    name: str,
    webhook_path: str,
    available_in_mcp: bool,
) -> dict:
    _id = workflow_id or "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(16))
    settings: dict = {"executionOrder": "v1"}
    if available_in_mcp:
        settings["availableInMCP"] = True
    return {
        "id": _id,
        "name": name,
        "active": False,
        "meta": {"templateCredsSetupCompleted": False},
        "nodes": [
            {
                "parameters": {
                    "httpMethod": "POST",
                    "path": webhook_path,
                    "responseMode": "lastNode",
                    "options": {},
                },
                "id": str(uuid.uuid4()),
                "name": "Webhook",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2,
                "position": [0, 0],
                "webhookId": f"mvp-rss-{uuid.uuid4().hex[:8]}",
            },
            {
                "parameters": {"url": "={{ $json.body.endpoint }}", "options": {}},
                "id": str(uuid.uuid4()),
                "name": "RSS Read",
                "type": "n8n-nodes-base.rssFeedRead",
                "typeVersion": 1.2,
                "position": [280, 0],
            },
            {
                "parameters": {
                    "method": "POST",
                    "url": "http://api:8000/api/webhooks/ingest-complete",
                    "authentication": "none",
                    "sendHeaders": True,
                    "headerParameters": {
                        "parameters": [
                            {"name": "X-Ingest-Secret", "value": secret},
                        ]
                    },
                    "sendBody": True,
                    "specifyBody": "json",
                    "jsonBody": "={{ JSON.stringify({ connector_id: $('Webhook').first().json.body.id, title: ($json.title || '(untitled)').toString().substring(0, 2000), body: ($json.contentSnippet || $json.content || '').toString().substring(0, 50000), url: ($json.link || $json.guid || '').toString() || null, author: ($json.creator || $json.author || '').toString() || null, published_at: $json.isoDate || $json.pubDate || null }) }}",
                    "options": {"timeout": 120000},
                },
                "id": str(uuid.uuid4()),
                "name": "Ingest to API",
                "type": "n8n-nodes-base.httpRequest",
                "typeVersion": 4.2,
                "position": [560, 0],
                "retryOnFail": True,
                "maxTries": 2,
                "onError": "continueRegularOutput",
            },
            {
                "parameters": {
                    "mode": "runOnceForAllItems",
                    "jsCode": "const items = $input.all();\nreturn [{ json: { ok: true, items_posted: items.length, sample: items[0]?.json } }];",
                },
                "id": str(uuid.uuid4()),
                "name": "Summarize",
                "type": "n8n-nodes-base.code",
                "typeVersion": 2,
                "position": [840, 0],
            },
        ],
        "connections": {
            "Webhook": {"main": [[{"node": "RSS Read", "type": "main", "index": 0}]]},
            "RSS Read": {"main": [[{"node": "Ingest to API", "type": "main", "index": 0}]]},
            "Ingest to API": {"main": [[{"node": "Summarize", "type": "main", "index": 0}]]},
        },
        "settings": settings,
        "staticData": None,
        "pinData": {},
        "tags": [],
    }


def main() -> None:
    p = argparse.ArgumentParser(description="Render n8n import JSON for MVP RSS ingest workflow.")
    p.add_argument("secret", help="INGEST_WEBHOOK_SECRET (static header in HTTP node)")
    p.add_argument(
        "--workflow-id",
        default=None,
        help="Fixed workflow id (updates existing workflow on import when set).",
    )
    p.add_argument(
        "--name",
        default="SENTIENT MVP - RSS ingest (auto)",
        help="Workflow display name.",
    )
    p.add_argument(
        "--webhook-path",
        default="sentient-mvp-rss-ingest",
        help="Webhook URL path segment (no leading slash).",
    )
    p.add_argument(
        "--mcp",
        action="store_true",
        help="Set settings.availableInMCP=true for n8n MCP exposure.",
    )
    args = p.parse_args()
    secret = args.secret.strip()
    if not secret:
        print("empty secret", file=sys.stderr)
        sys.exit(1)

    wf = build_workflow(
        secret=secret,
        workflow_id=args.workflow_id,
        name=args.name,
        webhook_path=args.webhook_path.strip().lstrip("/"),
        available_in_mcp=args.mcp,
    )
    json.dump([wf], sys.stdout, indent=2)


if __name__ == "__main__":
    main()
