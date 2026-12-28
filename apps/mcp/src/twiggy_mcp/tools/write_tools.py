from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Annotated, Any, Literal, TypedDict

from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import Field

from twiggy_mcp.api_client import CommerceApiClient
from twiggy_mcp.tools.common import (
    delete_json,
    get_json,
    patch_json,
    post_json,
    require_access_token,
    without_coordinates,
)

if TYPE_CHECKING:
    from mcp.server.mcpserver import MCPServer


DISH_ID_PATTERN = r"^D[0-9]{4,}$"
ORDER_ID_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
PREVIEW_ID_PATTERN = ORDER_ID_PATTERN
CART_ITEM_ID_PATTERN = ORDER_ID_PATTERN
MAX_CART_ITEM_QUANTITY = 20

AllergenChoice = Literal["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]
DietChoice = Literal["jain", "veg", "eggetarian", "nonveg"]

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

UPDATE_CART_ITEM_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=True,
    open_world_hint=True,
)

REMOVE_CART_ITEM_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=True,
    idempotent_hint=False,
    open_world_hint=True,
)

CLEAR_CART_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=True,
    idempotent_hint=True,
    open_world_hint=True,
)

ADDRESS_WRITE_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=False,
    open_world_hint=True,
)

SET_DEFAULT_ADDRESS_ANNOTATIONS = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=True,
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


class UpdateCartItemOutput(TypedDict):
    cart: dict[str, Any]


class RemoveCartItemOutput(TypedDict):
    cart: dict[str, Any]


class ClearCartOutput(TypedDict):
    cart: dict[str, Any]


class SaveAddressOutput(TypedDict):
    address: dict[str, Any]


class SetDefaultAddressOutput(TypedDict):
    address: dict[str, Any]


class UpdateProfilePreferencesOutput(TypedDict):
    profile: dict[str, Any]


def _inr_to_paise(value: float) -> int:
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ToolError("budget_inr must be a positive number with at most two decimal places") from exc
    if amount <= 0:
        raise ToolError("budget_inr must be greater than zero")
    paise = amount * 100
    if paise != paise.to_integral_value():
        raise ToolError("budget_inr supports at most two decimal places")
    return int(paise)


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
        name="update_cart_item",
        description=(
            "Update the quantity of an existing cart item for the authenticated user. "
            "Accepts only the cart item UUID and new quantity (1-20); Express revalidates "
            "dish availability, guardrails, and budget. Returns the updated cart DTO."
        ),
        annotations=UPDATE_CART_ITEM_ANNOTATIONS,
    )
    async def update_cart_item(
        cart_item_id: Annotated[
            str,
            Field(pattern=CART_ITEM_ID_PATTERN, description="Cart item UUID"),
        ],
        quantity: Annotated[
            int,
            Field(ge=1, le=MAX_CART_ITEM_QUANTITY, description="New quantity (1-20)"),
        ],
    ) -> UpdateCartItemOutput:
        token = require_access_token()
        return await patch_json(
            client,
            f"/api/cart/items/{cart_item_id}",
            access_token=token,
            json={"quantity": quantity},
        )

    @mcp.tool(
        name="remove_cart_item",
        description=(
            "Remove one existing cart item from the authenticated user's cart by cart "
            "item UUID. Returns the updated cart DTO. Do not retry automatically after "
            "an ambiguous timeout."
        ),
        annotations=REMOVE_CART_ITEM_ANNOTATIONS,
    )
    async def remove_cart_item(
        cart_item_id: Annotated[
            str,
            Field(pattern=CART_ITEM_ID_PATTERN, description="Cart item UUID"),
        ],
    ) -> RemoveCartItemOutput:
        token = require_access_token()
        return await delete_json(
            client,
            f"/api/cart/items/{cart_item_id}",
            access_token=token,
        )

    @mcp.tool(
        name="clear_cart",
        description=(
            "Clear all items from the authenticated user's cart. Accepts no arguments; "
            "identity comes only from the bearer token. Returns the emptied cart DTO."
        ),
        annotations=CLEAR_CART_ANNOTATIONS,
    )
    async def clear_cart() -> ClearCartOutput:
        token = require_access_token()
        return await delete_json(client, "/api/cart", access_token=token)

    @mcp.tool(
        name="save_address",
        description=(
            "Create or update a delivery address after the user has confirmed the "
            "interpreted address from resolve_address. Provide address_id to update an "
            "existing address, or label/city/address_line to create one. Coordinates are "
            "resolved server-side; never ask for or send latitude/longitude. Set "
            "confirm=true only after explicit user confirmation."
        ),
        annotations=ADDRESS_WRITE_ANNOTATIONS,
    )
    async def save_address(
        confirm: Annotated[
            Literal[True],
            Field(description="Must be explicitly true only after the user confirms the interpreted address"),
        ],
        address_id: Annotated[
            str | None,
            Field(pattern=ORDER_ID_PATTERN, description="Existing address UUID to update; omit to create"),
        ] = None,
        label: Annotated[
            str | None,
            Field(max_length=60, description="Address label such as Home, Work, or College"),
        ] = None,
        city: Annotated[
            str | None,
            Field(max_length=80, description="City"),
        ] = None,
        address_line: Annotated[
            str | None,
            Field(max_length=300, description="Human-readable delivery address"),
        ] = None,
        is_default: Annotated[
            bool | None,
            Field(description="Whether this should become the default delivery address"),
        ] = None,
    ) -> SaveAddressOutput:
        if confirm is not True:
            raise ToolError("confirm must be explicitly true after the user confirms the address")
        token = require_access_token()
        body: dict[str, Any] = {}
        if label is not None:
            body["label"] = label
        if city is not None:
            body["city"] = city
        if address_line is not None:
            body["address_line"] = address_line
        if is_default is not None:
            body["is_default"] = is_default

        if address_id is not None:
            result = await patch_json(
                client,
                f"/api/addresses/{address_id}",
                access_token=token,
                json=body,
            )
        else:
            result = await post_json(client, "/api/addresses", access_token=token, json=body)
        address = result.get("address") if isinstance(result, dict) else None
        return {"address": without_coordinates(address)}

    @mcp.tool(
        name="set_default_address",
        description=(
            "Set an existing saved address as the authenticated user's default delivery "
            "address by address UUID. Use list_addresses to resolve labels such as Home "
            "or College to an address_id first."
        ),
        annotations=SET_DEFAULT_ADDRESS_ANNOTATIONS,
    )
    async def set_default_address(
        address_id: Annotated[
            str,
            Field(pattern=ORDER_ID_PATTERN, description="Address UUID to make default"),
        ],
    ) -> SetDefaultAddressOutput:
        token = require_access_token()
        result = await patch_json(
            client,
            f"/api/addresses/{address_id}",
            access_token=token,
            json={"is_default": True},
        )
        address = result.get("address") if isinstance(result, dict) else None
        return {"address": without_coordinates(address)}

    @mcp.tool(
        name="update_profile_preferences",
        description=(
            "Update the authenticated user's saved food preferences after they ask "
            "to change diet, allergens, budget, or maximum spice level. Use "
            "add_allergens/remove_allergens for allergy statements so unrelated "
            "allergens are preserved. budget_inr is in INR and is converted to "
            "paise server-side. Only call this when the user clearly requested a "
            "preference change; report success only from the returned profile."
        ),
        annotations=ADDITIVE_WRITE_ANNOTATIONS,
    )
    async def update_profile_preferences(
        diet: Annotated[
            DietChoice | None,
            Field(description="Diet preference to save: jain, veg, eggetarian, or nonveg"),
        ] = None,
        allergens: Annotated[
            list[AllergenChoice] | None,
            Field(description="Replace the full allergen list; omit to leave unchanged"),
        ] = None,
        add_allergens: Annotated[
            list[AllergenChoice] | None,
            Field(description="Allergens to add without removing existing ones"),
        ] = None,
        remove_allergens: Annotated[
            list[AllergenChoice] | None,
            Field(description="Allergens to remove without changing others"),
        ] = None,
        budget_inr: Annotated[
            float | None,
            Field(gt=0, description="Maximum food budget in INR (converted to paise)"),
        ] = None,
        clear_budget: Annotated[
            bool,
            Field(description="Clear the saved budget preference when true"),
        ] = False,
        max_spice_level: Annotated[
            int | None,
            Field(ge=0, le=5, description="Maximum spice level from 0 to 5"),
        ] = None,
        clear_max_spice: Annotated[
            bool,
            Field(description="Clear the saved maximum spice preference when true"),
        ] = False,
    ) -> UpdateProfilePreferencesOutput:
        if allergens is not None and (add_allergens is not None or remove_allergens is not None):
            raise ToolError("Provide either allergens or add_allergens/remove_allergens, not both")
        if clear_budget and budget_inr is not None:
            raise ToolError("Provide either budget_inr or clear_budget, not both")
        if clear_max_spice and max_spice_level is not None:
            raise ToolError("Provide either max_spice_level or clear_max_spice, not both")
        if add_allergens is not None and len(add_allergens) == 0:
            add_allergens = None
        if remove_allergens is not None and len(remove_allergens) == 0:
            remove_allergens = None
        has_changes = any(
            value is not None
            for value in (diet, allergens, add_allergens, remove_allergens, budget_inr, max_spice_level)
        ) or clear_budget or clear_max_spice
        if not has_changes:
            raise ToolError("No preference changes provided")

        token = require_access_token()
        body: dict[str, Any] = {}
        if diet is not None:
            body["diet"] = diet
        if budget_inr is not None:
            body["default_budget_paise"] = _inr_to_paise(budget_inr)
        elif clear_budget:
            body["default_budget_paise"] = None
        if max_spice_level is not None:
            body["max_spice_level"] = max_spice_level
        elif clear_max_spice:
            body["max_spice_level"] = None

        if allergens is not None:
            body["allergens"] = list(dict.fromkeys(allergens))
        elif add_allergens is not None or remove_allergens is not None:
            current = await get_json(client, "/api/profile", access_token=token)
            profile = current.get("profile") if isinstance(current, dict) else None
            current_allergens = profile.get("allergens") if isinstance(profile, dict) else None
            current_list = (
                [item for item in current_allergens if isinstance(item, str)]
                if isinstance(current_allergens, list)
                else []
            )
            updated = set(current_list)
            if add_allergens is not None:
                updated.update(add_allergens)
            if remove_allergens is not None:
                updated.difference_update(remove_allergens)
            new_list = sorted(updated)
            if not (current_allergens is None and add_allergens is None and not new_list):
                body["allergens"] = new_list

        result = await patch_json(client, "/api/profile", access_token=token, json=body)
        profile = result.get("profile") if isinstance(result, dict) else None
        if not isinstance(profile, dict):
            raise ToolError("PROFILE_UPDATE_FAILED: profile update response was invalid")
        return {"profile": profile}

    @mcp.tool(
        name="preview_order",
        description=(
            "Create a checkout preview for the authenticated user's current cart. "
            "Returns the server-calculated preview ID, item snapshot, charges, final "
            "payable total, and expiry. No prices are calculated locally. Use the "
            "preview total to verify the user's budget before recommending or "
            "confirming an order."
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
            "Place an order from a checkout preview. Requires preview_id, a "
            "single-use approval_id from the trusted approval endpoint, and "
            "confirm=true. For orders above ₹2,000, also pass "
            "high_value_acknowledged=true after explicit user acknowledgement. "
            "confirm alone is not consent; Express enforces the approval. This "
            "creates a real order, marks the preview used, and clears the cart. "
            "Never retry automatically after an ambiguous timeout."
        ),
        annotations=DESTRUCTIVE_WRITE_ANNOTATIONS,
    )
    async def place_order(
        preview_id: Annotated[
            str,
            Field(pattern=PREVIEW_ID_PATTERN, description="Checkout preview UUID"),
        ],
        approval_id: Annotated[
            str,
            Field(pattern=ORDER_ID_PATTERN, description="Single-use order approval UUID from the trusted approval endpoint"),
        ],
        confirm: Annotated[
            Literal[True],
            Field(description="Must be explicitly true to place the order"),
        ],
        high_value_acknowledged: Annotated[
            Literal[True] | None,
            Field(description="Must be true for orders above ₹2,000"),
        ] = None,
    ) -> PlaceOrderOutput:
        if confirm is not True:
            raise ToolError("confirm must be explicitly true to place an order")
        token = require_access_token()
        payload: dict[str, Any] = {"preview_id": preview_id, "approval_id": approval_id, "confirm": confirm}
        if high_value_acknowledged is True:
            payload["high_value_acknowledged"] = True
        return await post_json(
            client,
            "/api/orders",
            access_token=token,
            json=payload,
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
