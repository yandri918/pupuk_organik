import os

class Settings:
    PROJECT_NAME: str = "AgriSensa BioFertilizer Studio"
    PROJECT_VERSION: str = "1.0.0"
    PROJECT_DESCRIPTION: str = "Platform Pembuatan & Optimasi Pupuk Organik (Padat & Cair) Berbasis Python & AI"
    PORT: int = int(os.environ.get("PORT", 8000))
    HOST: str = "0.0.0.0"
    DATABASE_URL: str = os.environ.get("DATABASE_URL", "")
    FIREBASE_API_KEY: str = os.environ.get("FIREBASE_API_KEY", "")
    FIREBASE_AUTH_DOMAIN: str = os.environ.get("FIREBASE_AUTH_DOMAIN", "")
    FIREBASE_PROJECT_ID: str = os.environ.get("FIREBASE_PROJECT_ID", "")
    FIREBASE_APP_ID: str = os.environ.get("FIREBASE_APP_ID", "")

settings = Settings()
