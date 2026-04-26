import os
from cryptography.fernet import Fernet

_fernet: Fernet | None = None


def _fernet_instance() -> Fernet:
    global _fernet
    if _fernet is None:
        key = (os.getenv("ENCRYPTION_KEY") or "").strip()
        if not key:
            raise RuntimeError("ENCRYPTION_KEY is required")
        _fernet = Fernet(key.encode("utf-8"))
    return _fernet


def encrypt_secret(raw: str) -> str:
    return _fernet_instance().encrypt(raw.encode("utf-8")).decode("utf-8")


def decrypt_secret(ciphertext: str) -> str:
    return _fernet_instance().decrypt(ciphertext.encode("utf-8")).decode("utf-8")


def preview_secret(raw: str) -> str:
    if len(raw) < 8:
        return "****"
    return f"{raw[:3]}...****{raw[-4:]}"
