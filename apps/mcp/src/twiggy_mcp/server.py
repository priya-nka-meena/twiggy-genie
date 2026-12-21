from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse
import uvicorn

from twiggy_mcp.config import load_settings

settings = load_settings()

mcp = MCPServer(name="twiggy-genie-mcp")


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
