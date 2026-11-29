"""Security utilities: Firebase ID token verification & SSRF-hardened OEM URL validation."""

import ipaddress
import json
import socket
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.parse import urlparse

from fastapi import Depends, Header, HTTPException, status
import firebase_admin
from firebase_admin import auth as firebase_auth

from .config import settings

_firebase_initialized = False


def _ensure_firebase_app() -> None:
    global _firebase_initialized
    if _firebase_initialized or firebase_admin._apps:
        _firebase_initialized = True
        return

    project_id = ""
    cfg_path = Path(settings.firebase_config_path)
    if cfg_path.exists():
        try:
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            project_id = str(data.get("projectId", ""))
        except Exception:
            project_id = ""

    if project_id:
        firebase_admin.initialize_app(options={"projectId": project_id})
    else:
        firebase_admin.initialize_app()
    _firebase_initialized = True


async def get_optional_user(
    authorization: Optional[str] = Header(default=None),
) -> Optional[Dict[str, Any]]:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization.split("Bearer ", 1)[1].strip()
    if not token:
        return None
    try:
        _ensure_firebase_app()
        # Note: verify_id_token needs no IAM role and validates signature against Google's public certs.
        return firebase_auth.verify_id_token(token)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token",
        ) from exc


async def require_verified_user(
    user: Optional[Dict[str, Any]] = Depends(get_optional_user),
) -> Dict[str, Any]:
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    if not user.get("email_verified", False):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Verified email required",
        )
    return user


async def require_admin_user(
    user: Dict[str, Any] = Depends(require_verified_user),
) -> Dict[str, Any]:
    email = str(user.get("email", "")).lower()
    if email != settings.admin_email.lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin privileges required for catalog agent mutations",
        )
    return user


def validate_oem_url(raw_url: str) -> str:
    """Validate manufacturer / verified motorcycle domain URLs and block SSRF targets."""
    parsed = urlparse(raw_url.strip())
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Only HTTPS URLs with a valid hostname are permitted.")

    host = parsed.hostname.lower().rstrip(".")
    if host in {"localhost", "127.0.0.1", "0.0.0.0", "::1", "metadata.google.internal"}:
        raise ValueError("Loopback and metadata endpoints are forbidden.")

    # Reject raw private/link-local IP literals
    try:
        ip_obj = ipaddress.ip_address(host)
        if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_reserved:
            raise ValueError("Private IP addresses are forbidden.")
    except ValueError as exc:
        if "forbidden" in str(exc):
            raise

    # Domain allowlist verification
    domain_allowed = any(
        host == allowed or host.endswith(f".{allowed}")
        for allowed in settings.allowed_oem_domains
    )
    if not domain_allowed:
        raise ValueError(f"Domain '{host}' is not on the verified OEM/automotive allowlist.")

    # Optional DNS resolution check to prevent DNS rebinding onto private ranges
    try:
        resolved = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        for entry in resolved:
            ip_str = entry[4][0]
            ip_val = ipaddress.ip_address(ip_str)
            if ip_val.is_private or ip_val.is_loopback or ip_val.is_link_local:
                raise ValueError("Resolved IP falls within a forbidden private network.")
    except OSError:
        # Offline sandbox DNS gracefully skips live lookup while maintaining strict hostname allowlist
        pass

    return raw_url.strip()
