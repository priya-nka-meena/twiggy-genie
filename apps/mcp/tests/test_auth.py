import unittest

import httpx
from starlette.requests import Request

from mcp.server.auth.middleware.bearer_auth import BearerAuthBackend

from twiggy_mcp.api_client import CommerceApiClient, CommerceApiError
from twiggy_mcp.auth import CommerceTokenVerifier


def make_client(handler):
    return CommerceApiClient(
        "http://api.test",
        timeout_seconds=5.0,
        connect_timeout_seconds=2.0,
        transport=httpx.MockTransport(handler),
    )


def profile_response(user_id: str = "user-123") -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "user": {
                "id": user_id,
                "email": "user@example.com",
                "full_name": "Test User",
                "created_at": "2026-01-01T00:00:00.000Z",
                "updated_at": "2026-01-01T00:00:00.000Z",
            },
            "profile": {
                "user_id": user_id,
                "diet": "nonveg",
                "allergens": [],
                "default_city": None,
                "default_budget_paise": None,
                "max_spice_level": 5,
                "created_at": "2026-01-01T00:00:00.000Z",
                "updated_at": "2026-01-01T00:00:00.000Z",
            },
        },
    )


class CommerceTokenVerifierTests(unittest.IsolatedAsyncioTestCase):
    async def test_valid_token_returns_access_token_with_user_subject(self):
        requests = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return profile_response("user-123")

        async with make_client(handler) as client:
            verifier = CommerceTokenVerifier(client)
            access = await verifier.verify_token("good-token")

        self.assertIsNotNone(access)
        assert access is not None
        self.assertEqual(access.token, "good-token")
        self.assertEqual(access.subject, "user-123")
        self.assertEqual(access.client_id, "twiggy-genie")
        self.assertEqual(access.scopes, [])
        self.assertIsNone(access.expires_at)
        self.assertIsNone(access.resource)
        self.assertEqual(access.claims, {"iss": "twiggy-genie-api"})
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].url.path, "/api/profile")
        self.assertEqual(requests[0].headers["authorization"], "Bearer good-token")

    async def test_invalid_expired_or_revoked_token_returns_none(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, json={"error": "Invalid or expired token"})

        async with make_client(handler) as client:
            verifier = CommerceTokenVerifier(client)
            self.assertIsNone(await verifier.verify_token("bad-token"))

    async def test_empty_or_blank_token_returns_none_without_http_call(self):
        calls = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            return profile_response()

        async with make_client(handler) as client:
            verifier = CommerceTokenVerifier(client)
            self.assertIsNone(await verifier.verify_token(""))
            self.assertIsNone(await verifier.verify_token("   "))

        self.assertEqual(calls, [])

    async def test_backend_operational_error_propagates(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, json={"error": "Internal server error"})

        async with make_client(handler) as client:
            verifier = CommerceTokenVerifier(client)
            with self.assertRaises(CommerceApiError) as ctx:
                await verifier.verify_token("good-token")

        self.assertEqual(ctx.exception.status_code, 500)


class BearerAuthBackendIntegrationTests(unittest.IsolatedAsyncioTestCase):
    def make_request(self, headers: list[tuple[bytes, bytes]]) -> Request:
        return Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/mcp",
                "headers": headers,
                "query_string": b"",
            }
        )

    async def test_missing_authorization_header_is_rejected(self):
        async with make_client(lambda request: profile_response()) as client:
            backend = BearerAuthBackend(CommerceTokenVerifier(client))
            result = await backend.authenticate(self.make_request([]))
        self.assertIsNone(result)

    async def test_malformed_authorization_header_is_rejected(self):
        async with make_client(lambda request: profile_response()) as client:
            backend = BearerAuthBackend(CommerceTokenVerifier(client))
            result = await backend.authenticate(
                self.make_request([(b"authorization", b"Basic abc123")])
            )
        self.assertIsNone(result)

    async def test_bearer_without_token_is_rejected(self):
        async with make_client(lambda request: profile_response()) as client:
            backend = BearerAuthBackend(CommerceTokenVerifier(client))
            result = await backend.authenticate(
                self.make_request([(b"authorization", b"Bearer ")])
            )
        self.assertIsNone(result)

    async def test_valid_bearer_token_authenticates_with_access_token(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return profile_response("user-456")

        async with make_client(handler) as client:
            backend = BearerAuthBackend(CommerceTokenVerifier(client))
            result = await backend.authenticate(
                self.make_request([(b"authorization", b"Bearer good-token")])
            )

        self.assertIsNotNone(result)
        credentials, user = result
        self.assertEqual(credentials.scopes, [])
        self.assertEqual(user.access_token.token, "good-token")
        self.assertEqual(user.access_token.subject, "user-456")


if __name__ == "__main__":
    unittest.main()
