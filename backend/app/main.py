import asyncio
import logging
import os
import re
import subprocess
import sys
import threading
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from web3 import Web3

_REPO_ROOT = str(Path(__file__).resolve().parents[2])
_REPO_PATH = Path(_REPO_ROOT)
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from .api import commands, devices, events, grid, health, proofs, readings, scenarios, security, ws
from .config import Settings
from .db.base import Base
from .db.session import ensure_schema, make_engine, make_session_factory
from .engines import load_engines
from .errors import ApiError
from .events.bus import EventBus
from .orchestrator.loop import Orchestrator
from .runtime import Runtime, load_backend_key, load_salt
from .trust.clock import SimClock
from .trust.rate_limiter import RateLimiter


def _registry_is_deployed(settings: Settings) -> bool:
    address = settings.registry_address
    if not Web3.is_address(address):
        return False
    web3 = Web3(
        Web3.HTTPProvider(settings.chain_rpc_url, request_kwargs={"timeout": 5})
    )
    if not web3.is_connected():
        return False
    return bool(web3.eth.get_code(Web3.to_checksum_address(address)))


def _deploy_contracts(settings: Settings) -> None:
    should_deploy = settings.deploy_on_start or not _registry_is_deployed(settings)
    if not should_deploy:
        os.environ["REGISTRY_ADDRESS"] = settings.registry_address
        if settings.credit_address:
            os.environ["CREDIT_ADDRESS"] = settings.credit_address
        os.environ["CHAIN_RPC_URL"] = settings.chain_rpc_url
        return

    contracts_dir = _REPO_PATH / "contracts"
    command = ["npx", "hardhat", "run", "scripts/deploy.ts", "--network", "localhost"]
    if os.name == "nt":
        command = [
            os.environ.get("COMSPEC", "cmd.exe"),
            "/d",
            "/c",
            "npx hardhat run scripts/deploy.ts --network localhost",
        ]
    result = subprocess.run(
        command,
        cwd=str(contracts_dir),
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    output = "\n".join(part for part in (result.stdout, result.stderr) if part)
    if result.returncode:
        raise RuntimeError(
            f"Hardhat deployment failed with exit code {result.returncode}: {output.strip()}"
        )

    credit_match = re.search(r"FlexCredit deployed to:\s*(0x[a-fA-F0-9]{40})", output)
    registry_match = re.search(r"VoltProofRegistry deployed to:\s*(0x[a-fA-F0-9]{40})", output)
    if credit_match is None or registry_match is None:
        raise RuntimeError("Hardhat deployment output did not contain both contract addresses")

    credit_address = credit_match.group(1)
    registry_address = registry_match.group(1)
    os.environ["REGISTRY_ADDRESS"] = registry_address
    os.environ["CREDIT_ADDRESS"] = credit_address
    os.environ["CHAIN_RPC_URL"] = settings.chain_rpc_url
    settings.registry_address = registry_address
    settings.credit_address = credit_address
    log = logging.getLogger("voltproof.contracts")
    log.info("Deployed VoltProof contracts: registry=%s credit=%s", registry_address, credit_address)


def error_body(code: str, message: str, request: Request) -> dict:
    return {
        "error": {"code": code, "message": message, "request_id": getattr(request.state, "request_id", "")}
    }


def create_app(settings: Optional[Settings] = None, use_real_engines: bool = True) -> FastAPI:
    settings = settings or Settings()
    logging.basicConfig(
        level=logging.INFO,
        format='{"time":"%(asctime)s","level":"%(levelname)s","logger":"%(name)s","msg":"%(message)s"}',
    )
    engine = make_engine(settings.database_url)
    Base.metadata.create_all(engine)
    ensure_schema(engine)
    rt = Runtime(
        settings=settings,
        engine=engine,
        session_factory=make_session_factory(engine),
        bus=EventBus(),
        clock=SimClock(settings.clock_mode),
        limiter=RateLimiter(settings.rate_limit_per_device_per_min),
        engines=load_engines(settings, use_real=use_real_engines),
        backend_key=load_backend_key(settings),
        device_salt=load_salt(settings),
    )
    rt.orchestrator = Orchestrator(rt)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        task = None
        if "pytest" not in sys.modules:
            await asyncio.to_thread(_deploy_contracts, settings)
        if settings.orchestrator_enabled:
            task = asyncio.create_task(rt.orchestrator.run_forever())
        try:
            yield
        finally:
            if task is not None:
                task.cancel()
            scenarios.stop_simulator_process(app)

    app = FastAPI(title="VoltProof Backend", version="0.1.0", lifespan=lifespan)
    app.state.rt = rt
    app.state.simulator_process = None
    app.state.simulator_lock = threading.Lock()
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_list,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def request_id(request: Request, call_next):
        request.state.request_id = uuid.uuid4().hex[:16]
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        return response

    @app.exception_handler(ApiError)
    async def api_error_handler(request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status_code, content=error_body(exc.code, exc.message, request))

    @app.exception_handler(RequestValidationError)
    async def validation_handler(request: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=422, content=error_body("BAD_SCHEMA", "request does not match the schema", request)
        )

    for module in (health, devices, readings, grid, commands, events, proofs, security, scenarios):
        app.include_router(module.router, prefix="/v1")
    app.include_router(scenarios.simulator_router, prefix="/v1")
    app.include_router(ws.router, prefix="/v1")
    return app


if "pytest" not in sys.modules:
    app = create_app()
