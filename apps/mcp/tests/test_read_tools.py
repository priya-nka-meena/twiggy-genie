import unittest

import httpx
from pydantic import ValidationError

from mcp.server.auth.middleware.auth_context import auth_context_var
from mcp.server.auth.middleware.bearer_auth import AuthenticatedUser
from mcp.server.auth.provider import AccessToken
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from twiggy_mcp.api_client import CommerceApiClient
from twiggy_mcp.tools import register_read_tools


ORDER_ID = "123e4567-e89b-42d3-a456-426614174000"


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


class ReadToolsTestCase(unittest.IsolatedAsyncioTestCase):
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

    async def test_tools_registered_with_expected_names_and_schemas(self):
        tools = {tool.name: tool for tool in await self.mcp.list_tools()}
        self.assertEqual(
            set(tools),
            {"search_restaurants", "get_menu", "view_cart", "track_order"},
        )

        search = tools["search_restaurants"].input_schema
        self.assertEqual(search["type"], "object")
        props = search["properties"]
        for key in (
            "city",
            "cuisine",
            "diet",
            "veg_only",
            "jain_friendly",
            "allergens",
            "exclude_allergens",
            "max_price_inr",
            "max_spice_level",
            "max_eta_minutes",
            "lat",
            "lng",
            "sort_by",
            "q",
            "limit",
            "offset",
        ):
            self.assertIn(key, props)
        self.assertNotIn("user_id", props)
        self.assertEqual(tools["search_restaurants"].output_schema["required"], ["restaurants", "count"])

        menu = tools["get_menu"].input_schema
        self.assertEqual(menu["required"], ["restaurant_id"])
        self.assertIn("restaurant_id", menu["properties"])
        self.assertNotIn("user_id", menu["properties"])
        self.assertEqual(tools["get_menu"].output_schema["required"], ["restaurant", "dishes", "count"])

        cart = tools["view_cart"].input_schema
        self.assertEqual(cart["properties"], {})
        self.assertNotIn("user_id", cart["properties"])
        self.assertEqual(tools["view_cart"].output_schema["required"], ["cart"])

        order = tools["track_order"].input_schema
        self.assertEqual(order["required"], ["order_id"])
        self.assertIn("order_id", order["properties"])
        self.assertNotIn("user_id", order["properties"])
        self.assertEqual(tools["track_order"].output_schema["required"], ["order"])

        for name, tool in tools.items():
            self.assertTrue(tool.annotations.read_only_hint, name)

    async def test_search_restaurants_maps_params_and_forwards_token(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(
                200,
                json={"restaurants": [{"id": "R001", "name": "Test"}], "count": 1},
            )

        self.handler = handler
        self.set_auth("tok-123", "user-9")

        result = await self.tool("search_restaurants").fn(
            city="Bengaluru",
            cuisine="South Indian",
            diet="veg",
            veg_only=True,
            jain_friendly=False,
            allergens=["dairy", "egg"],
            exclude_allergens=["peanut"],
            max_price_inr=500,
            max_spice_level=3,
            max_eta_minutes=45,
            lat=12.97,
            lng=77.59,
            sort_by="eta",
            q="dosa",
            limit=10,
            offset=5,
        )

        self.assertEqual(result, {"restaurants": [{"id": "R001", "name": "Test"}], "count": 1})
        self.assertEqual(len(self.requests), 1)
        request = self.requests[0]
        self.assertEqual(request.url.path, "/api/restaurants")
        self.assertEqual(request.headers["authorization"], "Bearer tok-123")
        params = request.url.params
        self.assertEqual(params["city"], "Bengaluru")
        self.assertEqual(params["cuisine"], "South Indian")
        self.assertEqual(params["diet"], "veg")
        self.assertEqual(params["veg_only"], "true")
        self.assertEqual(params["jain_friendly"], "false")
        self.assertEqual(params["allergens"], "dairy,egg")
        self.assertEqual(params["exclude_allergens"], "peanut")
        self.assertEqual(params["max_spice_level"], "3")
        self.assertEqual(params["max_eta_minutes"], "45")
        self.assertEqual(params["lat"], "12.97")
        self.assertEqual(params["lng"], "77.59")
        self.assertEqual(params["sort_by"], "eta")
        self.assertEqual(params["q"], "dosa")
        self.assertEqual(params["limit"], "10")
        self.assertEqual(params["offset"], "5")
        self.assertIn("max_price_inr", params)
        self.assertNotIn("user_id", params)

    async def test_get_menu_valid_request_and_schema_validation(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(
                200,
                json={
                    "restaurant": {"id": "R001", "name": "Test"},
                    "dishes": [{"id": "D0001", "name": "Dosa"}],
                    "count": 1,
                },
            )

        self.handler = handler
        self.set_auth()

        result = await self.tool("get_menu").fn(
            restaurant_id="R001",
            q="dosa",
            veg_only=True,
            limit=20,
        )

        self.assertEqual(result["count"], 1)
        request = self.requests[0]
        self.assertEqual(request.url.path, "/api/restaurants/R001/menu")
        self.assertEqual(request.headers["authorization"], "Bearer test-token")
        self.assertEqual(request.url.params["q"], "dosa")
        self.assertEqual(request.url.params["veg_only"], "true")
        self.assertEqual(request.url.params["limit"], "20")

        with self.assertRaises(ValidationError):
            self.tool("get_menu").fn_metadata.validate_arguments({"restaurant_id": "bad"})

    async def test_get_menu_restaurant_not_found_surfaces_error(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(404, json={"error": "Restaurant not found"})

        self.handler = handler
        self.set_auth()

        with self.assertRaises(ToolError) as ctx:
            await self.tool("get_menu").fn(restaurant_id="R999")
        self.assertIn("Restaurant not found", str(ctx.exception))
        self.assertIn("HTTP_404", str(ctx.exception))

    async def test_view_cart_uses_token_identity_only(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(200, json={"cart": {"id": "cart-1", "items": []}})

        self.handler = handler
        self.set_auth("cart-token", "user-42")

        result = await self.tool("view_cart").fn()
        self.assertEqual(result, {"cart": {"id": "cart-1", "items": []}})
        request = self.requests[0]
        self.assertEqual(request.url.path, "/api/cart")
        self.assertEqual(request.headers["authorization"], "Bearer cart-token")

        with self.assertRaises(TypeError):
            await self.tool("view_cart").fn(user_id="user-42")

    async def test_track_order_valid_and_foreign_not_found(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            if request.url.path == f"/api/orders/{ORDER_ID}":
                return httpx.Response(
                    200,
                    json={
                        "order": {
                            "id": ORDER_ID,
                            "status": "preparing",
                            "items": [],
                        }
                    },
                )
            return httpx.Response(404, json={"error": "Order not found", "code": "ORDER_NOT_FOUND"})

        self.handler = handler
        self.set_auth()

        result = await self.tool("track_order").fn(order_id=ORDER_ID)
        self.assertEqual(result["order"]["status"], "preparing")
        self.assertEqual(self.requests[0].url.path, f"/api/orders/{ORDER_ID}")
        self.assertEqual(self.requests[0].headers["authorization"], "Bearer test-token")

        with self.assertRaises(ToolError) as ctx:
            await self.tool("track_order").fn(order_id="223e4567-e89b-42d3-a456-426614174000")
        self.assertIn("ORDER_NOT_FOUND", str(ctx.exception))
        self.assertIn("Order not found", str(ctx.exception))

        with self.assertRaises(ValidationError):
            self.tool("track_order").fn_metadata.validate_arguments({"order_id": "not-a-uuid"})

    async def test_missing_auth_raises_tool_error(self):
        with self.assertRaises(ToolError) as ctx:
            await self.tool("view_cart").fn()
        self.assertIn("Authentication required", str(ctx.exception))

    async def test_backend_error_and_transport_error_surface_as_tool_errors(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return httpx.Response(500, json={"error": "boom"})

        self.handler = handler
        self.set_auth()

        with self.assertRaises(ToolError) as ctx:
            await self.tool("search_restaurants").fn()
        self.assertIn("HTTP_500", str(ctx.exception))
        self.assertIn("boom", str(ctx.exception))

        def failing_handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("connection refused")

        self.handler = failing_handler
        with self.assertRaises(ToolError) as ctx:
            await self.tool("view_cart").fn()
        self.assertIn("CONNECTION_ERROR", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
