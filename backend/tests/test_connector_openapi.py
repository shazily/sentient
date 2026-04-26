"""TASK 5: ensure connectors route module defines GET-by-id (avoids importing FastAPI on broken local installs)."""

import unittest
from pathlib import Path


class ConnectorRouteSourceTests(unittest.TestCase):
    def test_get_connector_detail_route_present(self) -> None:
        root = Path(__file__).resolve().parents[1]
        text = (root / "routes" / "connectors.py").read_text(encoding="utf-8")
        self.assertIn("@router.get(\"/{connector_id}\")", text)
        self.assertIn("async def get_connector_detail", text)
