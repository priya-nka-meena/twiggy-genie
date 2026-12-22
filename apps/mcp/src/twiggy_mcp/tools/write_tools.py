from typing import TYPE_CHECKING, Annotated, Any, Literal, TypedDict

from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import Field

from twiggy_mcp.api_client import CommerceApiClient
from twiggy_mcp.tools.common import post_json, require_access_token

if TYPE_CHECKING:
    from mcp.server.mcpserver import MCPServer


DISH_ID_PATTERN = r"^D[0-9]{4,}$"
ORDER_ID_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
PREVIEW_ID_PATTERN = ORDER_ID_PATTERN
MAX_CART_ITEM_QUANTITY = 20

ADDITIVE_WRITE_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=False,
    open_world_hint=True,
)

DESTRUCTIVE_WRITE_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=True,
    idempotent_hint=False,
    open_world_hint=True,
)


class AddToCartOutput(TypedDict):
    cart: dict[str, Any]


class PreviewOrderOutput(TypedDict):
    preview: dict[str, Any]


class PlaceOrderOutput(TypedDict):
    order: dict[str, Any]


class CancelOrderOutput(TypedDict):
    order: dict[str, Any]


def register_write_tools(mcp: "MCPServer", client: CommerceApiClient) -> None:
    @mcp.tool(
        name="add_to_cart",
        description=(
            "Add a dish to the authenticated user's cart. Express revalidates dish "
            "availability, single-restaurant consistency, quantity limits, budget, "
            "and guardrails. Returns the updated cart DTO."
        ),
        annotations=ADDITIVE_WRITE_ANNOTATIONS,
    )
    async def add_to_cart(
        dish_id: Annotated[
            str,
            Field(pattern=DISH_ID_PATTERN, description="Dish ID such as D0001"),
        ],
        quantity: Annotated[
            int,
            Field(ge=1, le=MAX_CART_ITEM_QUANTITY, description="Quantity to add (1-20)"),
        ],
    ) -> AddToCartOutput:
        token = require_access_token()
        return await post_json(
            client,
            "/api/cart/items",
            access_token=token,
            json={"dish_id": dish_id, "quantity": quantity},
        )

    @mcp.tool(
        name="preview_order",
        description=(
            "Create a checkout preview for the authenticated user's current cart. "
            "Returns the server-calculated preview ID, item snapshot, charges, total, "
            "and expiry. No prices are calculated locally."
        ),
        annotations=ADDITIVE_WRITE_ANNOTATIONS,
    )
    async def preview_order() -> PreviewOrderOutput:
        token = require_access_token()
        return await post_json(
            client,
            "/api/checkout/preview",
            access_token=token,
        )

    @mcp.tool(
        name="place_order",
        description=(
            "Place an order from a checkout preview. Requires preview_id and "
            "confirm=true. This creates a real order, marks the preview used, and "
            "clears the cart. Never retry automatically after an ambiguous timeout."
        ),
        annotations=DESTRUCTIVE_WRITE_ANNOTATIONS,
    )
    async def place_order(
        preview_id: Annotated[
            str,
            Field(pattern=PREVIEW_ID_PATTERN, description="Checkout preview UUID"),
        ],
        confirm: Annotated[
            Literal[True],
            Field(description="Must be explicitly true to place the order"),
        ],
    ) -> PlaceOrderOutput:
        if confirm is not True:
            raise ToolError("confirm must be explicitly true to place an order")
        token = require_access_token()
        return await post_json(
            client,
            "/api/orders",
            access_token=token,
            json={"preview_id": preview_id, "confirm": confirm},
        )

    @mcp.tool(
        name="cancel_order",
        description=(
            "Cancel an order owned by the authenticated user. Express enforces "
            "ownership, locking, and cancellation eligibility. Delivered or already "
            "cancelled orders cannot be cancelled."
        ),
        annotations=DESTRUCTIVE_WRITE_ANNOTATIONS,
    )
    async def cancel_order(
        order_id: Annotated[
            str,
            Field(pattern=ORDER_ID_PATTERN, description="Order UUID"),
        ],
    ) -> CancelOrderOutput:
        token = require_access_token()
        return await post_json(
            client,
            f"/api/orders/{order_id}/cancel",
            access_token=token,
        )
