import json
import logging
from contextlib import contextmanager
from typing import Any, Dict, List

from app.core.config import settings

try:
    import psycopg
    from psycopg.rows import dict_row
except ImportError:
    psycopg = None
    dict_row = None

logger = logging.getLogger(__name__)


def is_db_configured() -> bool:
    return bool(settings.DATABASE_URL and psycopg is not None)


@contextmanager
def get_connection():
    if not is_db_configured():
        raise RuntimeError("PostgreSQL DATABASE_URL belum dikonfigurasi.")
    conn = psycopg.connect(settings.DATABASE_URL, connect_timeout=5)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> bool:
    if not is_db_configured():
        return False
    try:
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS chemical_prices (
                        user_id TEXT NOT NULL DEFAULT 'default',
                        name TEXT NOT NULL,
                        price_per_kg DOUBLE PRECISION NOT NULL CHECK (price_per_kg >= 0),
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        PRIMARY KEY (user_id, name)
                    );
                    """
                )
                # Idempotent migration for earlier single-tenant chemical_prices table
                cur.execute(
                    """
                    DO $$
                    BEGIN
                        IF NOT EXISTS (
                            SELECT 1 FROM information_schema.columns
                            WHERE table_name = 'chemical_prices' AND column_name = 'user_id'
                        ) THEN
                            ALTER TABLE chemical_prices ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default';
                            ALTER TABLE chemical_prices DROP CONSTRAINT IF EXISTS chemical_prices_pkey;
                            ALTER TABLE chemical_prices ADD PRIMARY KEY (user_id, name);
                        END IF;
                    END $$;
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS saved_formulas (
                        id SERIAL PRIMARY KEY,
                        user_id TEXT NOT NULL DEFAULT 'default',
                        module_type TEXT NOT NULL,
                        title TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        result_json JSONB NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    );
                    """
                )
                cur.execute(
                    """
                    ALTER TABLE saved_formulas
                    ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT 'default';
                    """
                )
                cur.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_saved_formulas_user_created
                    ON saved_formulas (user_id, created_at DESC);
                    """
                )
        return True
    except Exception as exc:
        logger.warning("Database initialization skipped/failed: %s", exc)
        return False


def check_db_health() -> str:
    if not settings.DATABASE_URL:
        return "not_configured"
    if psycopg is None:
        return "driver_missing"
    try:
        with get_connection() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1;")
        return "connected"
    except Exception:
        return "error"


def get_saved_prices(user_id: str) -> Dict[str, float]:
    if not is_db_configured():
        return {}
    with get_connection() as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                "SELECT name, price_per_kg FROM chemical_prices WHERE user_id = %s ORDER BY name;",
                (user_id,),
            )
            rows = cur.fetchall()
            return {row["name"]: float(row["price_per_kg"]) for row in rows}


def upsert_saved_prices(user_id: str, prices: Dict[str, float]) -> Dict[str, float]:
    if not is_db_configured():
        raise ValueError("Database PostgreSQL belum aktif.")
    with get_connection() as conn:
        with conn.cursor() as cur:
            for name, price in prices.items():
                if price < 0:
                    raise ValueError(f"Harga untuk {name} tidak boleh negatif.")
                cur.execute(
                    """
                    INSERT INTO chemical_prices (user_id, name, price_per_kg, updated_at)
                    VALUES (%s, %s, %s, NOW())
                    ON CONFLICT (user_id, name)
                    DO UPDATE SET price_per_kg = EXCLUDED.price_per_kg, updated_at = NOW();
                    """,
                    (user_id, name, float(price)),
                )
    return get_saved_prices(user_id)


def clear_saved_prices(user_id: str) -> None:
    if not is_db_configured():
        raise ValueError("Database PostgreSQL belum aktif.")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM chemical_prices WHERE user_id = %s;", (user_id,))


def list_saved_formulas(user_id: str, limit: int = 30) -> List[Dict[str, Any]]:
    if not is_db_configured():
        return []
    safe_limit = max(1, min(limit, 100))
    with get_connection() as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                SELECT id, module_type, title, summary, result_json, created_at
                FROM saved_formulas
                WHERE user_id = %s
                ORDER BY created_at DESC
                LIMIT %s;
                """,
                (user_id, safe_limit),
            )
            rows = cur.fetchall()
            return [
                {
                    "id": row["id"],
                    "module_type": row["module_type"],
                    "title": row["title"],
                    "summary": row["summary"],
                    "result_json": row["result_json"],
                    "created_at": row["created_at"].isoformat() if row["created_at"] else None,
                }
                for row in rows
            ]


def create_saved_formula(
    user_id: str,
    module_type: str,
    title: str,
    summary: str,
    result_json: Dict[str, Any],
) -> Dict[str, Any]:
    if not is_db_configured():
        raise ValueError("Database PostgreSQL belum aktif.")
    with get_connection() as conn:
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(
                """
                INSERT INTO saved_formulas (user_id, module_type, title, summary, result_json)
                VALUES (%s, %s, %s, %s, %s::jsonb)
                RETURNING id, module_type, title, summary, result_json, created_at;
                """,
                (user_id, module_type, title, summary, json.dumps(result_json)),
            )
            row = cur.fetchone()
            return {
                "id": row["id"],
                "module_type": row["module_type"],
                "title": row["title"],
                "summary": row["summary"],
                "result_json": row["result_json"],
                "created_at": row["created_at"].isoformat() if row["created_at"] else None,
            }


def delete_saved_formula(user_id: str, formula_id: int) -> bool:
    if not is_db_configured():
        raise ValueError("Database PostgreSQL belum aktif.")
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM saved_formulas WHERE id = %s AND user_id = %s;",
                (formula_id, user_id),
            )
            return cur.rowcount > 0
