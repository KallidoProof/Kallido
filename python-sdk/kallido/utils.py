"""Utility helpers for the Kallido SDK."""

import hashlib
from pathlib import Path
from typing import Union

CHUNK_SIZE = 8192


def hash_file(path: Union[str, Path]) -> str:
    """Compute the SHA-256 hex digest of a file using chunked reading."""
    path = Path(path)
    sha256 = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(CHUNK_SIZE), b""):
            sha256.update(chunk)
    return sha256.hexdigest()


def hash_bytes(data: bytes) -> str:
    """Compute the SHA-256 hex digest of raw bytes."""
    return hashlib.sha256(data).hexdigest()
