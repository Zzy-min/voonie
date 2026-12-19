"""Internal operational metrics endpoint.

Disabled unless VOLING_METRICS_TOKEN is set. Requests without the correct
X-Metrics-Token header get a 404 so the endpoint's existence is not revealed.
The payload contains counters and state flags only, never user data.
"""
import hmac
import os

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from voonie.backend.app.services import metrics as metrics_service

router = APIRouter(tags=["Internal"], include_in_schema=False)


@router.get("/internal/metrics")
async def internal_metrics(request: Request) -> JSONResponse:
    token = os.getenv("VOLING_METRICS_TOKEN", "")
    supplied = request.headers.get("X-Metrics-Token", "")
    if not token or not hmac.compare_digest(supplied.encode(), token.encode()):
        return JSONResponse(status_code=404, content={"detail": "not found"})
    return JSONResponse(await metrics_service.collect(request.app))
