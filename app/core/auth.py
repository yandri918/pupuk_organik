from typing import Any, Dict, Optional
from fastapi import Header, HTTPException

from app.core.config import settings

try:
    import jwt
    from jwt import PyJWKClient
except ImportError:
    jwt = None
    PyJWKClient = None

FIREBASE_JWKS_URL = (
    "https://www.googleapis.com/service_accounts/v1/jwk/"
    "securetoken@system.gserviceaccount.com"
)
_jwks_client = PyJWKClient(FIREBASE_JWKS_URL, cache_keys=True) if PyJWKClient else None


def is_firebase_configured() -> bool:
    return bool(
        settings.FIREBASE_API_KEY
        and settings.FIREBASE_AUTH_DOMAIN
        and settings.FIREBASE_PROJECT_ID
    )


def get_firebase_web_config() -> Dict[str, Any]:
    if not is_firebase_configured():
        return {"enabled": False}
    return {
        "enabled": True,
        "apiKey": settings.FIREBASE_API_KEY,
        "authDomain": settings.FIREBASE_AUTH_DOMAIN,
        "projectId": settings.FIREBASE_PROJECT_ID,
        "appId": settings.FIREBASE_APP_ID,
    }


def verify_firebase_token(id_token: str) -> Dict[str, Any]:
    if not is_firebase_configured():
        raise HTTPException(
            status_code=503,
            detail="Firebase Auth belum dikonfigurasi di server.",
        )
    if jwt is None or _jwks_client is None:
        raise HTTPException(
            status_code=500,
            detail="Library verifikasi JWT belum tersedia di server.",
        )
    try:
        signing_key = _jwks_client.get_signing_key_from_jwt(id_token)
        decoded = jwt.decode(
            id_token,
            signing_key.key,
            algorithms=["RS256"],
            audience=settings.FIREBASE_PROJECT_ID,
            issuer=f"https://securetoken.google.com/{settings.FIREBASE_PROJECT_ID}",
            options={"require": ["exp", "iat", "sub"]},
        )
        uid = decoded.get("sub")
        if not uid:
            raise HTTPException(status_code=401, detail="Token Firebase tidak valid (UID kosong).")
        return {
            "uid": uid,
            "email": decoded.get("email", ""),
            "name": decoded.get("name", ""),
            "picture": decoded.get("picture", ""),
        }
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Sesi login tidak valid atau kedaluwarsa. Silakan masuk ulang dengan Google.",
        )


def require_firebase_user(
    authorization: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    if not is_firebase_configured():
        raise HTTPException(
            status_code=503,
            detail="Firebase Auth belum dikonfigurasi di server.",
        )
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=401,
            detail="Silakan masuk dengan akun Google terlebih dahulu.",
        )
    token = authorization[7:].strip()
    if not token:
        raise HTTPException(
            status_code=401,
            detail="Token login tidak ditemukan.",
        )
    return verify_firebase_token(token)
