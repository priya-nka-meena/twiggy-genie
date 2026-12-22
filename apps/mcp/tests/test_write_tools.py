import inspect
import json
import unittest

import httpx
from pydantic import ValidationError

from mcp.server.auth.middleware.auth_context import auth_context_var
from mcp.server.auth.middleware.bearer_auth import AuthenticatedUser
from mcp.server.auth.provider import AccessToken
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

import twiggy_mcp.tools.write_tools as write_tools_module
from twiggy_mcp.api_client import CommerceApiClient
from twiggy_mcp.tools import register_read_tools, register_write_tools


PREVIEW_ID = "223e4567-e89b-42d3-a456-426614174000"
ORDER_ID = "323e4567-e89b-42d3-a456-426614174000"


def make_access_token(token: str = "test-token", subject: str = "user-1") -> AccessToken:
    return AccessToken(
        token=token,
        client_id="twiggy-genie",
        scopes=[],
        expires_at=None,
        resource=None,
        subject=subject,
        claims={"iss": "twiggy-genie-api"},
    )


class WriteToolsTestCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.requests = []
        self.handler = self._default_handler
        self.mcp = MCPServer(name="test-tools")
        self.client = CommerceApiClient(
            "http://api.test",
            timeout_seconds=5.0,
            connect_timeout_seconds=2.0,
            transport=httpx.MockTransport(self._dispatch),
        )
        self.addAsyncCleanup(self.client.aclose)
        register_read_tools(self.mcp, self.client)
        register_write_tools(self.mcp, self.client)

    def _default_handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(500, json={"error": "unhandled"})

    def _dispatch(self, request: httpx.Request) -> httpx.Response:
        return self.handler(request)

    def tool(self, name: str):
        tool = self.mcp._tool_manager.get_tool(name)
        assert tool is not None
        return tool

    def set_auth(self, token: str = "test-token", subject: str = "user-1") -> None:
        user = AuthenticatedUser(make_access_token(token, subject))
        auth_context_var.set(user)

    async def test_eight_tools_registered_and_write_tools_not_read_only(self):
        tools = {tool.name: tool for tool in await self.mcp.list_tools()}
        self.assertEqual(
            set(tools),
            {
                "search_restaurants",
                "get_menu",
                "view_cart",
                "track_order",
                "add_to_cart",
                "preview_order",
                "place_order",
                "cancel_order",
            },
        )
        for name in ("add_to_cart", "preview_order", "place_order", "cancel_order"):
            self.assertFalse(tools[name].annotations.read_only_hint, name)
            self.assertNotIn("user_id", tools[name].input_schema["properties"])
        for name in ("search_restaurants", "get_menu", "view_cart", "track_order"):
            self.assertTrue(tools[name].annotations.read_only_hint, name)

    async def test_add_to_cart_valid_request(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(200, json={"cart": {"id": "cart-1", "items": [{"dish_id": "D0001"}]}})

        self.handler = handler
        self.set_auth("cart-token", "user-7")

        result = await self.tool("add_to_cart").fn(dish_id="D0001", quantity=2)
        self.assertEqual(result, {"cart": {"id": "cart-1", "items": [{"dish_id": "D0001"}]}})
        request = self.requests[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.url.path, "/api/cart/items")
        self.assertEqual(request.headers["authorization"], "Bearer cart-token")
        self.assertEqual(json.loads(request.content), {"dish_id": "D0001", "quantity": 2})

    async def test_add_to_cart_invalid_dish_id_and_quantity(self):
        tool = self.tool("add_to_cart")
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"dish_id": "bad", "quantity": 1})
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"dish_id": "D0001", "quantity": 0})
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"dish_id": "D0001", "quantity": 21})
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"dish_id": "D0001", "quantity": 1.5})

    async def test_add_to_cart_backend_errors_and_transport(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(422, json={"error": "over budget", "code": "GUARDRAIL_VIOLATION"})

        self.handler = handler
        self.set_auth()
        with self.assertRaises(ToolError) as ctx:
            await self.tool("add_to_cart").fn(dish_id="D0001", quantity=1)
        self.assertIn("GUARDRAIL_VIOLATION", str(ctx.exception))
        self.assertIn("over budget", str(ctx.exception))

        def not_found(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(404, json={"error": "Dish D9999 not found", "code": "DISH_NOT_FOUND"})

        self.handler = not_found
        with self.assertRaises(ToolError) as ctx:
            await self.tool("add_to_cart").fn(dish_id="D9999", quantity=1)
        self.assertIn("DISH_NOT_FOUND", str(ctx.exception))

        def failing(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            raise httpx.ConnectError("connection refused")

        self.handler = failing
        with self.assertRaises(ToolError) as ctx:
            await self.tool("add_to_cart").fn(dish_id="D0001", quantity=1)
        self.assertIn("CONNECTION_ERROR", str(ctx.exception))

    async def test_preview_order_valid_and_no_local_pricing(self):
        preview = {
            "id": PREVIEW_ID,
            "cart_id": "cart-1",
            "cart_version": 3,
            "restaurant": {"id": "R001"},
            "items": [{"dish_id": "D0001", "quantity": 2}],
            "item_count": 2,
            "subtotal_paise": 40000,
            "subtotal_inr": 400.0,
            "delivery_fee_paise": 5000,
            "delivery_fee_inr": 50.0,
            "tax_paise": 3600,
            "tax_inr": 36.0,
            "other_charges_paise": 0,
            "other_charges_inr": 0.0,
            "total_paise": 48600,
            "total_inr": 486.0,
            "expires_at": "2026-12-23T01:30:00.000Z",
            "high_value_acknowledgement_required": False,
            "created_at": "2026-12-23T01:20:00.000Z",
        }

        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(201, json={"preview": preview})

        self.handler = handler
        self.set_auth("preview-token", "user-3")

        result = await self.tool("preview_order").fn()
        self.assertEqual(set(result.keys()), {"preview"})
        self.assertEqual(result["preview"]["total_paise"], 48600)
        self.assertEqual(result["preview"]["total_inr"], 486.0)
        request = self.requests[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.url.path, "/api/checkout/preview")
        self.assertEqual(request.headers["authorization"], "Bearer preview-token")

    async def test_preview_order_empty_cart_and_guardrail(self):
        def empty(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(422, json={"error": "Cannot create checkout preview for an empty cart", "code": "EMPTY_CART"})

        self.handler = empty
        self.set_auth()
        with self.assertRaises(ToolError) as ctx:
            await self.tool("preview_order").fn()
        self.assertIn("EMPTY_CART", str(ctx.exception))

        def guardrail(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(422, json={"error": "violates constraints", "code": "GUARDRAIL_VIOLATION"})

        self.handler = guardrail
        with self.assertRaises(ToolError) as ctx:
            await self.tool("preview_order").fn()
        self.assertIn("GUARDRAIL_VIOLATION", str(ctx.exception))

    async def test_place_order_schema_requires_preview_and_explicit_true(self):
        tool = self.tool("place_order")
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({})
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"preview_id": PREVIEW_ID})
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"preview_id": PREVIEW_ID, "confirm": False})
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"preview_id": "bad", "confirm": True})
        props = tool.fn_metadata.arg_model.model_json_schema(by_alias=True)["properties"]
        self.assertEqual(set(props), {"preview_id", "confirm"})
        for forbidden in ("user_id", "subtotal", "total", "delivery_fee", "tax", "status", "price"):
            self.assertNotIn(forbidden, props)

    async def test_place_order_rejects_non_true_confirmation_at_runtime(self):
        self.set_auth()
        with self.assertRaises(ToolError) as ctx:
            await self.tool("place_order").fn(preview_id=PREVIEW_ID, confirm=False)
        self.assertIn("confirm must be explicitly true", str(ctx.exception))
        self.assertEqual(len(self.requests), 0)

    async def test_place_order_valid_forwards_only_preview_and_confirm(self):
        order = {"id": ORDER_ID, "preview_id": PREVIEW_ID, "status": "placed", "total_paise": 48600}

        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(201, json={"order": order})

        self.handler = handler
        self.set_auth("place-token", "user-5")

        result = await self.tool("place_order").fn(preview_id=PREVIEW_ID, confirm=True)
        self.assertEqual(result, {"order": order})
        request = self.requests[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.url.path, "/api/orders")
        self.assertEqual(request.headers["authorization"], "Bearer place-token")
        self.assertEqual(json.loads(request.content), {"preview_id": PREVIEW_ID, "confirm": True})

    async def test_place_order_preview_errors(self):
        cases = [
            (409, "PREVIEW_EXPIRED", "Checkout preview has expired"),
            (409, "PREVIEW_STALE", "Cart changed after checkout preview was created"),
            (409, "PREVIEW_ALREADY_USED", "Checkout preview has already been used"),
            (404, "PREVIEW_NOT_FOUND", "Checkout preview not found"),
        ]
        for status, code, message in cases:
            with self.subTest(code=code):
                def handler(request: httpx.Request, status=status, code=code, message=message) -> httpx.Response:
                    self.requests.append(request)
                    return httpx.Response(status, json={"error": message, "code": code})

                self.handler = handler
                self.set_auth()
                with self.assertRaises(ToolError) as ctx:
                    await self.tool("place_order").fn(preview_id=PREVIEW_ID, confirm=True)
                self.assertIn(code, str(ctx.exception))
                self.assertIn(message, str(ctx.exception))

    async def test_place_order_timeout_does_not_retry(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            raise httpx.ConnectTimeout("timed out")

        self.handler = handler
        self.set_auth()
        with self.assertRaises(ToolError) as ctx:
            await self.tool("place_order").fn(preview_id=PREVIEW_ID, confirm=True)
        self.assertIn("TIMEOUT", str(ctx.exception))
        self.assertEqual(len(self.requests), 1)

    async def test_cancel_order_valid(self):
        order = {"id": ORDER_ID, "status": "cancelled", "cancelled_at": "2026-12-23T01:25:00.000Z"}

        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(200, json={"order": order})

        self.handler = handler
        self.set_auth("cancel-token", "user-9")

        result = await self.tool("cancel_order").fn(order_id=ORDER_ID)
        self.assertEqual(result, {"order": order})
        request = self.requests[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(request.url.path, f"/api/orders/{ORDER_ID}/cancel")
        self.assertEqual(request.headers["authorization"], "Bearer cancel-token")

    async def test_cancel_order_invalid_and_error_cases(self):
        tool = self.tool("cancel_order")
        with self.assertRaises(ValidationError):
            tool.fn_metadata.validate_arguments({"order_id": "not-a-uuid"})

        cases = [
            (404, "ORDER_NOT_FOUND", "Order not found"),
            (409, "ORDER_NOT_CANCELLABLE", "Order cannot be cancelled from status 'delivered'"),
            (409, "ORDER_NOT_CANCELLABLE", "Order cannot be cancelled from status 'cancelled'"),
        ]
        for status, code, message in cases:
            with self.subTest(message=message):
                def handler(request: httpx.Request, status=status, code=code, message=message) -> httpx.Response:
                    self.requests.append(request)
                    return httpx.Response(status, json={"error": message, "code": code})

                self.handler = handler
                self.set_auth()
                with self.assertRaises(ToolError) as ctx:
                    await self.tool("cancel_order").fn(order_id=ORDER_ID)
                self.assertIn(code, str(ctx.exception))
                self.assertIn(message, str(ctx.exception))

    async def test_missing_auth_rejected_for_write_tools(self):
        with self.assertRaises(ToolError) as ctx:
            await self.tool("add_to_cart").fn(dish_id="D0001", quantity=1)
        self.assertIn("Authentication required", str(ctx.exception))
        with self.assertRaises(ToolError):
            await self.tool("place_order").fn(preview_id=PREVIEW_ID, confirm=True)

    def test_write_tools_do_not_access_postgres_directly(self):
        source = inspect.getsource(write_tools_module)
        self.assertNotIn("psycopg", source)
        self.assertNotIn("postgresql", source.lower())
        self.assertNotIn("import pg", source)


if __name__ == "__main__":
    unittest.main()
