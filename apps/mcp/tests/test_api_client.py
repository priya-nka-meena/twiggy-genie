import unittest

import httpx

from twiggy_mcp.api_client import (
    CommerceApiClient,
    CommerceApiError,
    CommerceApiTransportError,
)


def make_client(handler):
    return CommerceApiClient(
        "http://api.test",
        timeout_seconds=5.0,
        connect_timeout_seconds=2.0,
        transport=httpx.MockTransport(handler),
    )


class CommerceApiClientTests(unittest.IsolatedAsyncioTestCase):
    async def test_forwards_bearer_token_unchanged(self):
        requests = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"ok": True})

        token = "tok.en~123_-ABC"
        async with make_client(handler) as client:
            data = await client.get("/api/profile", access_token=token)

        self.assertEqual(data, {"ok": True})
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0].url.path, "/api/profile")
        self.assertEqual(requests[0].headers["authorization"], f"Bearer {token}")

    async def test_maps_backend_error_and_preserves_code(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                409,
                json={
                    "error": "Order cannot be cancelled",
                    "code": "ORDER_NOT_CANCELLABLE",
                    "violations": [{"field": "status"}],
                },
            )

        async with make_client(handler) as client:
            with self.assertRaises(CommerceApiError) as ctx:
                await client.post("/api/orders/123/cancel", access_token="token")

        err = ctx.exception
        self.assertEqual(err.status_code, 409)
        self.assertEqual(err.code, "ORDER_NOT_CANCELLABLE")
        self.assertEqual(err.message, "Order cannot be cancelled")
        self.assertEqual(err.details["violations"], [{"field": "status"}])

    async def test_maps_unauthorized_backend_response(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(401, json={"error": "Invalid or expired token"})

        async with make_client(handler) as client:
            with self.assertRaises(CommerceApiError) as ctx:
                await client.get("/api/profile", access_token="bad-token")

        self.assertEqual(ctx.exception.status_code, 401)
        self.assertEqual(ctx.exception.message, "Invalid or expired token")

    async def test_maps_timeout_to_transport_error(self):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectTimeout("timed out")

        async with make_client(handler) as client:
            with self.assertRaises(CommerceApiTransportError) as ctx:
                await client.get("/api/profile", access_token="token")

        self.assertEqual(ctx.exception.code, "TIMEOUT")
        self.assertIsNone(ctx.exception.status_code)

    async def test_maps_connection_failure_to_transport_error(self):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("connection refused")

        async with make_client(handler) as client:
            with self.assertRaises(CommerceApiTransportError) as ctx:
                await client.get("/api/profile", access_token="token")

        self.assertEqual(ctx.exception.code, "CONNECTION_ERROR")
        self.assertIsNone(ctx.exception.status_code)

    async def test_rejects_non_json_success_response(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                content=b"not-json",
                headers={"content-type": "text/plain"},
            )

        async with make_client(handler) as client:
            with self.assertRaises(CommerceApiError) as ctx:
                await client.get("/api/profile", access_token="token")

        self.assertEqual(ctx.exception.status_code, 200)
        self.assertEqual(ctx.exception.code, "INVALID_RESPONSE")

    async def test_maps_non_json_error_response(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, content=b"upstream exploded")

        async with make_client(handler) as client:
            with self.assertRaises(CommerceApiError) as ctx:
                await client.get("/api/profile", access_token="token")

        self.assertEqual(ctx.exception.status_code, 500)
        self.assertEqual(ctx.exception.message, "upstream exploded")

    async def test_requires_access_token(self):
        async with make_client(lambda request: httpx.Response(200, json={})) as client:
            with self.assertRaises(ValueError):
                await client.get("/api/profile", access_token="")

    async def test_client_closes_http_client(self):
        client = make_client(lambda request: httpx.Response(200, json={}))
        await client.aclose()
        self.assertTrue(client._client.is_closed)


if __name__ == "__main__":
    unittest.main()
