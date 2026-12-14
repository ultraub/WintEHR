"""
Teaching EMR System - Main Application
A lightweight EMR for educational purposes with FHIR and CDS Hooks support
"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import uvicorn
import logging
import os

# Import database lifecycle functions
from logging_setup import configure_logging

configure_logging()  # root logger + per-worker files; must precede every other import that logs

from database import init_db, close_db

# Import all routers
from api.routers import register_all_routers

# Import performance monitoring
from api.middleware.performance import setup_performance_monitoring

# Import security middleware
from api.middleware.security_middleware import setup_security_middleware

# Initialize FastAPI app
app = FastAPI(
    title="Teaching EMR System",
    description="A modern EMR system for teaching clinical workflows, FHIR, and CDS Hooks",
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    redirect_slashes=False  # Disable automatic slash redirects
)

# Set up security middleware (includes HTTPS enforcement, security headers, and secure CORS)
# NOTE: In production, this will enforce HTTPS and add security headers
setup_security_middleware(app)

# Set up performance monitoring
setup_performance_monitoring(app)

# Set up SMART on FHIR token validation middleware
# Controlled by SMART_ENABLED env var (default: true)
# SMART_ALLOW_UNPROTECTED=true allows unauthenticated reads for demo mode
from api.smart.middleware import setup_smart_middleware
setup_smart_middleware(app)

# Add default CORS for development if security middleware is disabled
if os.getenv("DISABLE_SECURITY_MIDDLEWARE", "false").lower() == "true":
    cors_origins = [
        o.strip() for o in
        os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173").split(",")
        if o.strip()
    ]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

# Register all routers using centralized registration
register_all_routers(app)

# Serve static files (if directory exists)
import os
if os.path.exists("static"):
    app.mount("/static", StaticFiles(directory="static", html=True), name="static")

# Root endpoint
@app.get("/")
async def root():
    return {
        "message": "Teaching EMR System API",
        "version": "1.0.0",
        "docs": "/docs",
        "health": "/health"
    }

# Health check endpoints.
# /health stays minimal and dependency-free — docker-compose and deploy.sh
# gate on it. /api/health is the detailed one: it reports routers that
# failed to register (FAILED_ROUTERS), so a feature that silently 404s
# shows up here instead of looking like a frontend bug. (This route was
# shadowed by the CDS Hooks router's generic /health for months — that
# route now lives at /api/cds-hooks/health.)
@app.get("/health")
async def health_check():
    return {"status": "healthy", "service": "Teaching EMR API"}

@app.get("/api/health")
async def api_health_check():
    from api.routers import DISABLED_MODULES, FAILED_ROUTERS, MODULE_ROUTERS, ROUTERS
    module_router_count = sum(
        len(entries) for key, entries in MODULE_ROUTERS.items()
        if key not in DISABLED_MODULES
    )
    return {
        "status": "degraded" if FAILED_ROUTERS else "healthy",
        "service": "Teaching EMR API",
        "routers": {
            "registered": len(ROUTERS) + module_router_count - len(FAILED_ROUTERS),
            "failed": FAILED_ROUTERS,
            # Module keys switched off via WINTEHR_DISABLED_MODULES — a
            # deliberately absent feature, distinct from a failed one.
            "disabled_modules": DISABLED_MODULES,
        },
    }

from api.websocket.connection_pool import connection_pool

# Startup event
@app.on_event("startup")
async def startup_event():
    await init_db()
    connection_pool.start_background_tasks()
    # Relay live-update broadcasts between uvicorn workers (api/websocket/relay.py).
    # Off without REDIS_URL — single-worker dev needs nothing shared.
    try:
        from api.websocket.connection_manager import manager as ws_manager

        await ws_manager.start_relay()
    except Exception as exc:  # noqa: BLE001 — live updates must not stop the app
        logging.getLogger("main").warning("WebSocket relay not started: %s", exc)
    # Ask HAPI to call us back on every write (api/fhir/hapi_subscription.py), so
    # writes that bypass the backend reach open screens too.
    try:
        from api.fhir.hapi_subscription import bridge as hapi_bridge

        hapi_bridge.start()
    except Exception as exc:  # noqa: BLE001
        logging.getLogger("main").warning("HAPI subscription bridge not started: %s", exc)
    # Seeded CDS Studio examples get the PlanDefinition the deploy step would
    # have given them (api/cds_studio/seed_reconcile.py); without it they are
    # neither listed nor fired.
    try:
        from api.cds_studio import seed_reconcile

        seed_reconcile.start()
    except Exception as exc:  # noqa: BLE001
        logging.getLogger("main").warning("CDS seed reconcile not started: %s", exc)
    # Command Center health history: one sampler loop per worker, elected per tick

    # (api/command_center/status_history.py). COMMAND_CENTER_SAMPLE_SECONDS=0 disables.
    try:
        from api.command_center.status_history import start_sampler

        start_sampler()
    except Exception as exc:  # noqa: BLE001 — a missing module must not stop the app
        logging.getLogger("main").warning("Status sampler not started: %s", exc)

# Shutdown event
@app.on_event("shutdown")
async def shutdown_event():
    try:
        from api.websocket.connection_manager import manager as ws_manager

        await ws_manager.stop_relay()
    except Exception:  # noqa: BLE001
        pass
    try:
        from api.fhir.hapi_subscription import bridge as hapi_bridge

        hapi_bridge.stop()
    except Exception:  # noqa: BLE001
        pass
    await close_db()

if __name__ == "__main__":
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        # Security middleware already sets "Server: HealthcareServer";
        # uvicorn's own header duplicated it (nginx warned on every response).
        server_header=False,
        port=8000,
        reload=True
    )