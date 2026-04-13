import os
from cryptography.fernet import Fernet


ENCRYPTION_KEY = os.getenv("ENCRYPTION_KEY")
if not ENCRYPTION_KEY:
    raise RuntimeError("ENCRYPTION_KEY is required")

fernet = Fernet(ENCRYPTION_KEY)


def encrypt_secret(raw: str) -> str:
    return fernet.encrypt(raw.encode("utf-8")).decode("utf-8")


def decrypt_secret(ciphertext: str) -> str:
    return fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")


def preview_secret(raw: str) -> str:
    if len(raw) < 8:
        return "****"
    return f"{raw[:3]}...****{raw[-4:]}"
