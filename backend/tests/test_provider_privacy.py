"""TASK 4 / security: provider API responses must never expose raw API keys."""

import os
import unittest
from cryptography.fernet import Fernet
from unittest.mock import patch

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-provider-privacy-12345")
os.environ.setdefault("ENCRYPTION_KEY", Fernet.generate_key().decode())

from crypto import encrypt_secret  # noqa: E402
from models import LLMProviderConfig  # noqa: E402
from services import llm_provider_view  # noqa: E402


class ProviderPrivacyTests(unittest.TestCase):
    def test_serialize_provider_masks_key(self) -> None:
        cfg = LLMProviderConfig(
            name="Unit Test Provider",
            provider_type="openai",
            api_key_encrypted=encrypt_secret("sk-test-secret-value-not-for-production"),
            active_model="gpt-4o-mini",
        )
        out = llm_provider_view.serialize_provider(cfg)
        self.assertNotIn("api_key", out)
        self.assertNotIn("api_key_encrypted", out)
        self.assertIn("api_key_preview", out)
        preview = out["api_key_preview"]
        self.assertIsNotNone(preview)
        self.assertNotIn("sk-test-secret-value-not-for-production", preview)

    def test_resolved_ollama_base_prefers_env(self) -> None:
        with patch.dict(os.environ, {"OLLAMA_URL": "http://ollama:11434"}):
            url = llm_provider_view.resolved_base_url("local_ollama", None)
            self.assertEqual(url, "http://ollama:11434")
        with patch.dict(os.environ, {"OLLAMA_URL": ""}):
            url2 = llm_provider_view.resolved_base_url("local_ollama", "http://custom:11434")
            self.assertEqual(url2, "http://custom:11434")
