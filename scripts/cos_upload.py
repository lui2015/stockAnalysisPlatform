#!/usr/bin/env python3
"""Generic COS object helper used by Node services on Lighthouse.

Credentials are read only from the server-local .env file.  Usage:
  cos_upload.py <key>                 upload stdin to COS, print JSON with url
  cos_upload.py --delete <key>        delete one COS object
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
from pathlib import Path

ENV_FILE = os.environ.get("COS_ENV_FILE", "/opt/experience/backend/.env")
KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$")
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
}


def load_env() -> dict[str, str]:
    cfg: dict[str, str] = {}
    env_path = Path(ENV_FILE)
    if not env_path.exists():
        return cfg
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        cfg[key.strip()] = value.strip().strip('"').strip("'")
    return cfg


def get_client():
    cfg = load_env()
    bucket = os.environ.get("COS_BUCKET") or cfg.get("COS_BUCKET") or "lyman-1258661753"
    region = os.environ.get("COS_REGION") or cfg.get("COS_REGION") or "ap-guangzhou"
    secret_id = os.environ.get("COS_SECRET_ID") or cfg.get("COS_SECRET_ID", "")
    secret_key = os.environ.get("COS_SECRET_KEY") or cfg.get("COS_SECRET_KEY", "")
    if not secret_id or not secret_key:
        raise RuntimeError("COS credentials missing")
    from qcloud_cos import CosConfig, CosS3Client

    client = CosS3Client(
        CosConfig(
            Region=region,
            SecretId=secret_id,
            SecretKey=secret_key,
            Scheme="https",
        )
    )
    return client, bucket, region


def validate_key(key: str) -> str:
    if not KEY_RE.fullmatch(key) or ".." in key or key.startswith("/"):
        raise RuntimeError("invalid COS key")
    return key


def main() -> None:
    args = sys.argv[1:]
    client, bucket, region = get_client()

    if len(args) == 2 and args[0] == "--delete":
        key = validate_key(args[1])
        client.delete_object(Bucket=bucket, Key=key)
        print(json.dumps({"ok": True, "deleted": key}, ensure_ascii=False))
        return

    if len(args) != 1:
        raise RuntimeError("usage: cos_upload.py <key> | --delete <key>")
    key = validate_key(args[0])
    data = sys.stdin.buffer.read()
    if not data:
        raise RuntimeError("empty upload body")
    suffix = Path(key).suffix.lower()
    content_type = CONTENT_TYPES.get(suffix) or mimetypes.guess_type(key)[0] or "application/octet-stream"
    client.put_object(
        Bucket=bucket,
        Body=data,
        Key=key,
        ContentType=content_type,
        ACL="public-read",
    )
    url = f"https://{bucket}.cos.{region}.myqcloud.com/{key}"
    print(json.dumps({"ok": True, "url": url, "key": key, "size": len(data)}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
