from __future__ import annotations

from mcp.server.auth.provider import AccessToken

from twiggy_mcp.api_client import CommerceApiClient, CommerceApiError


class CommerceTokenVerifier:
    """Verify Twiggy Genie bearer tokens through the Express API.

    The Express API remains the source of truth for token validity, expiry,
    and revocation. This verifier performs a read-only profile lookup with the
    caller's bearer token and maps the result onto the MCP SDK AccessToken
    model. The raw token is never logged or stored.
    """

    def __init__(self, client: CommerceApiClient) -> None:
        self._client = client

    async def verify_token(self, token: str) -> AccessToken | None:
        if not token or not token.strip():
            return None

        try:
            profile = await self._client.get("/api/profile", access_token=token)
        except CommerceApiError as exc:
            if exc.status_code in (401, 403):
                return None
            raise

        user = profile.get("user") if isinstance(profile, dict) else None
        user_id = user.get("id") if isinstance(user, dict) else None
        if not isinstance(user_id, str) or not user_id:
            return None

        return AccessToken(
            token=token,
            client_id="twiggy-genie",
            scopes=[],
            expires_at=None,
            resource=None,
            subject=user_id,
            claims={"iss": "twiggy-genie-api"},
        )
