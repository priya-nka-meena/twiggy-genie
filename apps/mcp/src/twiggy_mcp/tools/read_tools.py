from typing import TYPE_CHECKING, Annotated, Any, Literal, Optional, TypedDict

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.mcpserver.exceptions import ToolError
from mcp_types import ToolAnnotations
from pydantic import BaseModel, Field

from twiggy_mcp.api_client import CommerceApiClient, CommerceApiError
from twiggy_mcp.tools.common import post_json, without_coordinates

if TYPE_CHECKING:
    from mcp.server.mcpserver import MCPServer


AllergenLiteral = Literal["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]
DietLiteral = Literal["jain", "veg", "eggetarian", "nonveg"]
SortLiteral = Literal["rating", "price", "eta"]

RESTAURANT_ID_PATTERN = r"^R[0-9]{3,}$"
ORDER_ID_PATTERN = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)

READ_ONLY_ANNOTATIONS = ToolAnnotations(
    read_only_hint=True,
    destructive_hint=False,
    idempotent_hint=True,
    open_world_hint=True,
)


class DeliveryLocationPayload(BaseModel):
    resolved: bool
    source: Optional[str]
    city: Optional[str]
    has_coordinates: bool


class GetDeliveryLocationOutput(BaseModel):
    location: DeliveryLocationPayload


class ListAddressesOutput(TypedDict):
    addresses: list[dict[str, Any]]
    count: int


class ResolveAddressOutput(TypedDict):
    address: dict[str, Any]


class SearchRestaurantsOutput(TypedDict):
    restaurants: list[dict[str, Any]]
    count: int
    location: dict[str, Any]


class GetMenuOutput(TypedDict):
    restaurant: dict[str, Any]
    dishes: list[dict[str, Any]]
    count: int


class ViewCartOutput(TypedDict):
    cart: dict[str, Any]


class TrackOrderOutput(TypedDict):
    order: dict[str, Any]


def _require_access_token() -> str:
    token = get_access_token()
    if token is None or not token.token:
        raise ToolError("Authentication required: missing bearer token")
    return token.token


def _clean_params(params: dict[str, Any]) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for key, value in params.items():
        if value is None:
            continue
        if isinstance(value, bool):
            cleaned[key] = "true" if value else "false"
        elif isinstance(value, list):
            cleaned[key] = ",".join(str(item) for item in value)
        else:
            cleaned[key] = value
    return cleaned


def _tool_error(exc: CommerceApiError) -> ToolError:
    if exc.status_code is not None:
        code = exc.code or f"HTTP_{exc.status_code}"
        return ToolError(f"{code}: {exc.message}")
    return ToolError(f"{exc.code or 'API_ERROR'}: {exc.message}")


async def _get_json(
    client: CommerceApiClient,
    path: str,
    *,
    access_token: str,
    params: dict[str, Any] | None = None,
) -> Any:
    try:
        return await client.get(path, access_token=access_token, params=params)
    except CommerceApiError as exc:
        raise _tool_error(exc) from exc


def register_read_tools(mcp: "MCPServer", client: CommerceApiClient) -> None:
    @mcp.tool(
        name="get_delivery_location",
        description=(
            "Get the authenticated user's saved delivery-location context: their "
            "default delivery address or supported profile city. Call this before "
            "location-dependent searches such as 'near me' or ETA requests. "
            "Coordinates are intentionally not returned; omit city/lat/lng in "
            "search_restaurants so the API uses the saved delivery address."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def get_delivery_location() -> GetDeliveryLocationOutput:
        token = _require_access_token()
        return await _get_json(client, "/api/profile/delivery-location", access_token=token)

    @mcp.tool(
        name="get_profile_preferences",
        description=(
            "Get the authenticated user's saved food preferences: diet, allergens, "
            "default city, budget, and maximum spice level. Preference fields are "
            "null when unset; an empty allergens array means the user explicitly "
            "selected no allergens."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def get_profile_preferences() -> dict[str, Any]:
        token = _require_access_token()
        result = await _get_json(client, "/api/profile", access_token=token)
        profile = result.get("profile") if isinstance(result, dict) else None
        if not isinstance(profile, dict):
            raise ToolError("PROFILE_UNAVAILABLE: profile response was invalid")
        budget_paise = profile.get("default_budget_paise")
        return {
            "diet": profile.get("diet"),
            "allergens": profile.get("allergens"),
            "default_city": profile.get("default_city"),
            "default_budget_paise": budget_paise,
            "default_budget_inr": (budget_paise / 100) if isinstance(budget_paise, int) else None,
            "max_spice_level": profile.get("max_spice_level"),
        }

    @mcp.tool(
        name="list_addresses",
        description=(
            "List the authenticated user's saved delivery addresses. Returns address "
            "labels, human-readable address lines, cities, and default flags; "
            "coordinates are intentionally omitted."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def list_addresses() -> ListAddressesOutput:
        token = _require_access_token()
        data = await _get_json(client, "/api/addresses", access_token=token)
        addresses = data.get("addresses") if isinstance(data, dict) else []
        if not isinstance(addresses, list):
            addresses = []
        public_addresses = [without_coordinates(address) for address in addresses]
        count = data.get("count") if isinstance(data, dict) else None
        return {
            "addresses": public_addresses,
            "count": count if isinstance(count, int) else len(public_addresses),
        }

    @mcp.tool(
        name="resolve_address",
        description=(
            "Geocode and validate a human-readable delivery address without saving it. "
            "Returns the interpreted address for user confirmation. Never ask the user "
            "for latitude or longitude."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def resolve_address(
        address_line: Annotated[str, Field(min_length=1, max_length=300, description="Human-readable delivery address")],
        city: Annotated[str, Field(min_length=1, max_length=80, description="City")],
        label: Annotated[str | None, Field(max_length=60, description="Optional address label such as Home or Work")] = None,
    ) -> ResolveAddressOutput:
        token = _require_access_token()
        body: dict[str, Any] = {"address_line": address_line, "city": city}
        if label is not None:
            body["label"] = label
        return await post_json(client, "/api/addresses/resolve", access_token=token, json=body)

    @mcp.tool(
        name="search_restaurants",
        description=(
            "Search Twiggy Genie restaurants. Returns restaurant DTOs including "
            "rating, price band, open status, and ETA fields when location is known. "
            "For a saved default address or profile city, omit city/lat/lng so the "
            "API resolves the delivery location server-side; pass location params "
            "only when the user explicitly provides a different location."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def search_restaurants(
        city: Annotated[str | None, Field(description="City name filter")] = None,
        cuisine: Annotated[str | None, Field(description="Cuisine filter")] = None,
        diet: Annotated[
            DietLiteral | None,
            Field(description="Effective diet preference: jain, veg, eggetarian, or nonveg"),
        ] = None,
        veg_only: Annotated[bool | None, Field(description="Restrict to vegetarian restaurants")] = None,
        jain_friendly: Annotated[bool | None, Field(description="Restrict to Jain-friendly restaurants")] = None,
        allergens: Annotated[
            list[AllergenLiteral] | None,
            Field(description="Allergens to include in filtering (CSV-serialized for the API)"),
        ] = None,
        exclude_allergens: Annotated[
            list[AllergenLiteral] | None,
            Field(description="Allergens to exclude (CSV-serialized for the API)"),
        ] = None,
        max_price_inr: Annotated[float | None, Field(gt=0, description="Maximum dish item price in INR (excludes delivery fee and taxes)")] = None,
        max_spice_level: Annotated[int | None, Field(ge=0, le=5, description="Maximum spice level 0-5")] = None,
        max_eta_minutes: Annotated[int | None, Field(gt=0, description="Maximum delivery ETA in minutes")] = None,
        lat: Annotated[float | None, Field(ge=-90, le=90, description="Destination latitude for ETA")] = None,
        lng: Annotated[float | None, Field(ge=-180, le=180, description="Destination longitude for ETA")] = None,
        sort_by: Annotated[SortLiteral | None, Field(description="Sort by rating, price, or eta")] = None,
        q: Annotated[str | None, Field(description="Free-text restaurant search query")] = None,
        include_closed: Annotated[
            bool | None,
            Field(description="Include closed restaurants only when the user explicitly asks"),
        ] = None,
        limit: Annotated[int | None, Field(ge=1, le=120, description="Maximum restaurants to return")] = None,
        offset: Annotated[int | None, Field(ge=0, description="Pagination offset")] = None,
    ) -> SearchRestaurantsOutput:
        token = _require_access_token()
        params = _clean_params(
            {
                "city": city,
                "cuisine": cuisine,
                "diet": diet,
                "veg_only": veg_only,
                "jain_friendly": jain_friendly,
                "allergens": allergens,
                "exclude_allergens": exclude_allergens,
                "max_price_inr": max_price_inr,
                "max_spice_level": max_spice_level,
                "max_eta_minutes": max_eta_minutes,
                "lat": lat,
                "lng": lng,
                "sort_by": sort_by,
                "q": q,
                "include_closed": include_closed,
                "limit": limit,
                "offset": offset,
            }
        )
        return await _get_json(client, "/api/restaurants", access_token=token, params=params)

    @mcp.tool(
        name="get_menu",
        description=(
            "Get a restaurant menu by restaurant ID. Returns the restaurant DTO and "
            "dish DTOs with price, veg type, spice, allergens, and prep time."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def get_menu(
        restaurant_id: Annotated[
            str,
            Field(pattern=RESTAURANT_ID_PATTERN, description="Restaurant ID such as R001"),
        ],
        city: Annotated[str | None, Field(description="Delivery city for consistent distance/ETA")] = None,
        lat: Annotated[float | None, Field(ge=-90, le=90, description="Destination latitude for distance/ETA")] = None,
        lng: Annotated[float | None, Field(ge=-180, le=180, description="Destination longitude for distance/ETA")] = None,
        q: Annotated[str | None, Field(description="Free-text dish search query")] = None,
        diet: Annotated[
            DietLiteral | None,
            Field(description="Effective diet preference: jain, veg, eggetarian, or nonveg"),
        ] = None,
        veg_only: Annotated[bool | None, Field(description="Restrict to vegetarian dishes")] = None,
        jain_friendly: Annotated[bool | None, Field(description="Restrict to Jain-friendly dishes")] = None,
        allergens: Annotated[
            list[AllergenLiteral] | None,
            Field(description="Allergens to include in filtering (CSV-serialized for the API)"),
        ] = None,
        exclude_allergens: Annotated[
            list[AllergenLiteral] | None,
            Field(description="Allergens to exclude (CSV-serialized for the API)"),
        ] = None,
        max_price_inr: Annotated[float | None, Field(gt=0, description="Maximum dish item price in INR (excludes delivery fee and taxes)")] = None,
        min_spice: Annotated[int | None, Field(ge=0, le=5, description="Minimum spice level 0-5")] = None,
        max_spice: Annotated[int | None, Field(ge=0, le=5, description="Maximum spice level 0-5")] = None,
        max_prep_minutes: Annotated[int | None, Field(gt=0, description="Maximum prep time in minutes")] = None,
        limit: Annotated[int | None, Field(ge=1, le=200, description="Maximum dishes to return")] = None,
        offset: Annotated[int | None, Field(ge=0, description="Pagination offset")] = None,
    ) -> GetMenuOutput:
        token = _require_access_token()
        params = _clean_params(
            {
                "city": city,
                "lat": lat,
                "lng": lng,
                "q": q,
                "diet": diet,
                "veg_only": veg_only,
                "jain_friendly": jain_friendly,
                "allergens": allergens,
                "exclude_allergens": exclude_allergens,
                "max_price_inr": max_price_inr,
                "min_spice": min_spice,
                "max_spice": max_spice,
                "max_prep_minutes": max_prep_minutes,
                "limit": limit,
                "offset": offset,
            }
        )
        return await _get_json(
            client,
            f"/api/restaurants/{restaurant_id}/menu",
            access_token=token,
            params=params,
        )

    @mcp.tool(
        name="view_cart",
        description=(
            "View the authenticated user's cart. Identity comes only from the bearer "
            "token; no user ID argument is accepted."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def view_cart() -> ViewCartOutput:
        token = _require_access_token()
        return await _get_json(client, "/api/cart", access_token=token)

    @mcp.tool(
        name="track_order",
        description=(
            "Track an authenticated user's order by order ID. Returns the order DTO "
            "with derived timestamp-based status and timing fields."
        ),
        annotations=READ_ONLY_ANNOTATIONS,
    )
    async def track_order(
        order_id: Annotated[
            str,
            Field(pattern=ORDER_ID_PATTERN, description="Order UUID"),
        ],
    ) -> TrackOrderOutput:
        token = _require_access_token()
        return await _get_json(
            client,
            f"/api/orders/{order_id}",
            access_token=token,
        )
