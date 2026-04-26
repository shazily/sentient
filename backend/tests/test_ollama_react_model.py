"""Tests for Ollama /api/tags-based ReAct model selection."""
from __future__ import annotations

import json
import unittest
from unittest.mock import MagicMock, patch

from services.ollama_react_model import pick_ollama_react_model

_SAMPLE_TAGS = {
    "models": [
        {"name": "nomic-embed-text:latest", "details": {"family": "nomic-bert", "families": ["nomic-bert"]}},
        {"name": "google/gemini-2.5-flash:preview", "details": {"family": "gemma", "families": ["google"]}},
        {"name": "llama3.2:latest", "details": {"family": "llama", "families": ["llama"]}},
    ]
}


class OllamaReactModelTest(unittest.TestCase):
    @patch("services.ollama_react_model.httpx.Client")
    def test_gemini_replaced_by_llama(self, m_client: MagicMock) -> None:
        m_inst = MagicMock()
        m_client.return_value.__enter__.return_value = m_inst
        r = MagicMock()
        r.raise_for_status = MagicMock()
        r.json = lambda: _SAMPLE_TAGS
        m_inst.get.return_value = r
        n, note = pick_ollama_react_model("http://x:1", "google/gemini-2.5-flash:preview", api_key=None)
        self.assertEqual(n, "llama3.2:latest")
        self.assertIn("llama3.2", (note or "").lower() or n)


if __name__ == "__main__":
    unittest.main()
