from contextlib import asynccontextmanager

from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse
import uvicorn

from twiggy_mcp.api_client import CommerceApiClient
from twiggy_mcp.auth import CommerceTokenVerifier
from twiggy_mcp.config import load_settings
from twiggy_mcp.tools import register_read_tools, register_write_tools

settings = load_settings()
api_client = CommerceApiClient(
    settings.commerce_api_base_url,
    timeout_seconds=settings.commerce_api_timeout_seconds,
)
token_verifier = CommerceTokenVerifier(api_client)


@asynccontextmanager
async def lifespan(_server):
    try:
        yield {}
    finally:
        await api_client.aclose()


mcp = MCPServer(
    name="twiggy-genie-mcp",
    auth=AuthSettings(
        issuer_url=settings.mcp_issuer_url,
        resource_server_url=None,
        validate_token_resource=False,
        required_scopes=None,
    ),
    token_verifier=token_verifier,
    lifespan=lifespan,
)

register_read_tools(mcp, api_client)
register_write_tools(mcp, api_client)


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse(
        {
            "status": "ok",
            "service": "twiggy-genie-mcp",
            "transport": "streamable-http",
            "commerce_api_configured": bool(settings.commerce_api_base_url),
        }
    )


app = mcp.streamable_http_app(
    streamable_http_path="/mcp",
    stateless_http=False,
    host=settings.host,
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=settings.allowed_hosts,
        allowed_origins=settings.allowed_origins,
    ),
)


def main() -> None:
    uvicorn.run(app, host=settings.host, port=settings.port)


if __name__ == "__main__":
    main()
