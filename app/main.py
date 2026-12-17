import os
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from typing import Any, Dict, List

from app.core.config import settings
from app.core.auth import (
    is_firebase_configured,
    get_firebase_web_config,
    require_firebase_user,
)
from app.core.database import (
    init_db,
    check_db_health,
    get_saved_prices,
    upsert_saved_prices,
    clear_saved_prices,
    list_saved_formulas,
    create_saved_formula,
    delete_saved_formula,
)
from app.models.schemas import (
    SolidCalculationRequest, SolidCalculationResponse,
    SolidOptimizationRequest, SolidOptimizationResponse,
    LiquidDoseRequest, LiquidDoseResponse,
    LiquidSNIRequest, LiquidSNIResponse,
    POCBatchBrewRequest, POCBatchBrewResponse,
    POCFieldScheduleRequest, POCFieldScheduleResponse,
    POCTroubleshootItem, POCTankMixItem,
    FermentedChemicalPOCRequest, FermentedChemicalPOCResponse,
    EconomicsRequest, EconomicsResponse,
    ChemicalPricesUpdateRequest, SavedFormulaCreateRequest
)
from app.services.solid_fertilizer import (
    ORGANIC_DATABASE, SOLID_PRESET_RECIPES, calculate_solid_fertilizer
)
from app.services.liquid_fertilizer import (
    POC_RECIPES_DATABASE, MOL_COLLECTION, calculate_liquid_dosage, check_liquid_sni,
    calculate_poc_batch_brew, calculate_field_schedule,
    get_troubleshoot_database, get_tank_mix_guide
)
from app.services.fermented_chemical_poc import (
    get_chemical_catalog, calculate_fermented_chemical_poc
)
from app.services.optimizer import optimize_solid_formulation
from app.services.economics import calculate_economics

@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.PROJECT_VERSION,
    description=settings.PROJECT_DESCRIPTION,
    lifespan=lifespan,
)

app.add_middleware(GZipMiddleware, minimum_size=500)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class CachedStaticFiles(StaticFiles):
    """Serve static assets with browser cache headers."""

    async def get_response(self, path: str, scope: Any) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=3600"
        return response


STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
INDEX_PATH = os.path.join(STATIC_DIR, "index.html")
app.mount("/static", CachedStaticFiles(directory=STATIC_DIR), name="static")

# Precompute immutable catalog payloads once at startup
_SOLID_MATERIALS_PAYLOAD = {
    "materials": [
        {
            "name": name,
            "category": data["category"],
            "carbon_pct": data["carbon"],
            "n_pct": data["n"],
            "p_pct": data["p"],
            "k_pct": data["k"],
            "c_n_ratio": data["c_n"],
            "character": data["character"]
        }
        for name, data in ORGANIC_DATABASE.items()
    ]
}
_SOLID_RECIPES_PAYLOAD = {"recipes": SOLID_PRESET_RECIPES}
_LIQUID_RECIPES_PAYLOAD = {
    "poc_recipes": POC_RECIPES_DATABASE,
    "mol_collection": MOL_COLLECTION
}
_TROUBLESHOOTING_PAYLOAD = get_troubleshoot_database()
_TANK_MIX_PAYLOAD = get_tank_mix_guide()
_CHEMICAL_CATALOG_PAYLOAD = {"chemicals": get_chemical_catalog()}


@app.get("/", include_in_schema=False)
async def serve_index():
    if os.path.exists(INDEX_PATH):
        return FileResponse(INDEX_PATH)
    return {"message": f"Welcome to {settings.PROJECT_NAME}. UI index.html will be served here."}


@app.get("/api/health")
async def health_check():
    return {
        "status": "healthy",
        "app": settings.PROJECT_NAME,
        "version": settings.PROJECT_VERSION,
        "database": check_db_health(),
        "auth": "firebase" if is_firebase_configured() else "not_configured",
        "features": ["pupuk_padat", "pupuk_cair", "ai_optimizer", "economics", "postgres_storage", "firebase_auth"]
    }


@app.get("/api/auth/config")
async def auth_config_endpoint():
    return get_firebase_web_config()


@app.get("/api/solid/materials")
async def get_solid_materials(response: Response):
    response.headers["Cache-Control"] = "public, max-age=300"
    return _SOLID_MATERIALS_PAYLOAD


@app.post("/api/solid/calculate", response_model=SolidCalculationResponse)
async def calculate_solid(req: SolidCalculationRequest):
    try:
        return calculate_solid_fertilizer(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/solid/optimize", response_model=SolidOptimizationResponse)
async def optimize_solid(req: SolidOptimizationRequest):
    try:
        return optimize_solid_formulation(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/solid/recipes")
async def get_solid_recipes(response: Response):
    response.headers["Cache-Control"] = "public, max-age=300"
    return _SOLID_RECIPES_PAYLOAD


@app.get("/api/liquid/recipes")
async def get_liquid_recipes(response: Response):
    response.headers["Cache-Control"] = "public, max-age=300"
    return _LIQUID_RECIPES_PAYLOAD


@app.post("/api/liquid/calculate-dose", response_model=LiquidDoseResponse)
async def calculate_liquid_dose(req: LiquidDoseRequest):
    try:
        return calculate_liquid_dosage(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/liquid/sni-check", response_model=LiquidSNIResponse)
async def check_liquid_sni_endpoint(req: LiquidSNIRequest):
    try:
        return check_liquid_sni(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/liquid/batch-brew", response_model=POCBatchBrewResponse)
async def calculate_batch_brew_endpoint(req: POCBatchBrewRequest):
    try:
        return calculate_poc_batch_brew(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/liquid/field-schedule", response_model=POCFieldScheduleResponse)
async def calculate_field_schedule_endpoint(req: POCFieldScheduleRequest):
    try:
        return calculate_field_schedule(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/liquid/troubleshooting", response_model=List[POCTroubleshootItem])
async def get_troubleshooting_endpoint(response: Response):
    response.headers["Cache-Control"] = "public, max-age=300"
    return _TROUBLESHOOTING_PAYLOAD


@app.get("/api/liquid/tank-mix-guide", response_model=List[POCTankMixItem])
async def get_tank_mix_endpoint(response: Response):
    response.headers["Cache-Control"] = "public, max-age=300"
    return _TANK_MIX_PAYLOAD


@app.get("/api/liquid/chemical-fertilizers")
async def get_chemical_fertilizers_catalog_endpoint(response: Response):
    response.headers["Cache-Control"] = "public, max-age=300"
    return _CHEMICAL_CATALOG_PAYLOAD


@app.post("/api/liquid/fermented-chemical-poc", response_model=FermentedChemicalPOCResponse)
async def calculate_fermented_chemical_poc_endpoint(req: FermentedChemicalPOCRequest):
    try:
        return calculate_fermented_chemical_poc(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/economics/calculate", response_model=EconomicsResponse)
async def calculate_economics_endpoint(req: EconomicsRequest):
    try:
        return calculate_economics(req)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/db/prices")
async def get_db_prices_endpoint(user: Dict[str, Any] = Depends(require_firebase_user)):
    return {"prices": get_saved_prices(user["uid"]), "database": check_db_health()}


@app.put("/api/db/prices")
async def update_db_prices_endpoint(
    req: ChemicalPricesUpdateRequest,
    user: Dict[str, Any] = Depends(require_firebase_user),
):
    try:
        saved = upsert_saved_prices(user["uid"], req.prices)
        return {"prices": saved}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/db/prices")
async def reset_db_prices_endpoint(user: Dict[str, Any] = Depends(require_firebase_user)):
    try:
        clear_saved_prices(user["uid"])
        return {"status": "cleared"}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/db/formulas")
async def list_db_formulas_endpoint(
    limit: int = 30,
    user: Dict[str, Any] = Depends(require_firebase_user),
):
    return {"formulas": list_saved_formulas(user["uid"], limit=limit), "database": check_db_health()}


@app.post("/api/db/formulas")
async def create_db_formula_endpoint(
    req: SavedFormulaCreateRequest,
    user: Dict[str, Any] = Depends(require_firebase_user),
):
    try:
        return create_saved_formula(
            user_id=user["uid"],
            module_type=req.module_type,
            title=req.title,
            summary=req.summary,
            result_json=req.result_json,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.delete("/api/db/formulas/{formula_id}")
async def delete_db_formula_endpoint(
    formula_id: int,
    user: Dict[str, Any] = Depends(require_firebase_user),
):
    try:
        deleted = delete_saved_formula(user["uid"], formula_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Riwayat formula tidak ditemukan.")
        return {"deleted": True, "id": formula_id}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host=settings.HOST, port=settings.PORT, reload=True)
