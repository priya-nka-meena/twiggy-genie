from types import SimpleNamespace

import pytest

from twiggy_agent.gemini_schema import (
    ALLOWED_TOOLS,
    MissingToolsError,
    ToolNotAllowedError,
    _convert_schema,
    build_function_declarations,
    convert_tool,
)


def _tool(name: str, schema: dict, description: str = "") -> SimpleNamespace:
    return SimpleNamespace(name=name, description=description, input_schema=schema)


def _allowed_tools() -> list[SimpleNamespace]:
    return [
        _tool(
            "search_restaurants",
            {
                "type": "object",
                "properties": {
                    "city": {"type": "string", "description": "City"},
                    "diet": {"type": "string", "enum": ["veg", "eggetarian", "jain", "nonveg"]},
                    "veg_only": {"type": "boolean"},
                    "allergens": {"type": "array", "items": {"type": "string"}},
                    "exclude_allergens": {"type": "array", "items": {"type": "string"}},
                    "max_price_inr": {"type": "number", "minimum": 0},
                    "max_spice_level": {"type": "integer", "minimum": 0, "maximum": 5},
                    "max_eta_minutes": {"type": "integer", "minimum": 1},
                    "lat": {"type": "number"},
                    "lng": {"type": "number"},
                    "sort_by": {"type": "string", "enum": ["rating", "price", "eta"]},
                    "q": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                    "offset": {"type": "integer", "minimum": 0},
                },
                "required": [],
            },
            "Search restaurants",
        ),
        _tool(
            "get_menu",
            {
                "type": "object",
                "properties": {
                    "restaurant_id": {"type": "string", "pattern": "^R[0-9]{3,}$"},
                    "q": {"type": "string"},
                    "diet": {"type": "string", "enum": ["veg", "eggetarian", "jain", "nonveg"]},
                    "veg_only": {"type": "boolean"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                    "offset": {"type": "integer", "minimum": 0},
                },
                "required": ["restaurant_id"],
            },
            "Get menu",
        ),
        _tool("view_cart", {"type": "object", "properties": {}, "required": []}, "View cart"),
        _tool(
            "track_order",
            {
                "type": "object",
                "properties": {
                    "order_id": {
                        "type": "string",
                        "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                    }
                },
                "required": ["order_id"],
            },
            "Track order",
        ),
        _tool(
            "add_to_cart",
            {
                "type": "object",
                "properties": {
                    "dish_id": {"type": "string", "pattern": "^D[0-9]{4,}$"},
                    "quantity": {"type": "integer", "minimum": 1, "maximum": 20},
                },
                "required": ["dish_id", "quantity"],
            },
            "Add to cart",
        ),
        _tool(
            "update_cart_item",
            {
                "type": "object",
                "properties": {
                    "cart_item_id": {
                        "type": "string",
                        "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                    },
                    "quantity": {"type": "integer", "minimum": 1, "maximum": 20},
                },
                "required": ["cart_item_id", "quantity"],
            },
            "Update cart item",
        ),
        _tool(
            "remove_cart_item",
            {
                "type": "object",
                "properties": {
                    "cart_item_id": {
                        "type": "string",
                        "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                    }
                },
                "required": ["cart_item_id"],
            },
            "Remove cart item",
        ),
        _tool("clear_cart", {"type": "object", "properties": {}, "required": []}, "Clear cart"),
        _tool("preview_order", {"type": "object", "properties": {}, "required": []}, "Preview order"),
        _tool(
            "place_order",
            {
                "type": "object",
                "properties": {
                    "preview_id": {
                        "type": "string",
                        "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                    },
                    "confirm": {"type": "boolean", "const": True},
                },
                "required": ["preview_id", "confirm"],
            },
            "Place order",
        ),
        _tool(
            "cancel_order",
            {
                "type": "object",
                "properties": {
                    "order_id": {
                        "type": "string",
                        "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
                    }
                },
                "required": ["order_id"],
            },
            "Cancel order",
        ),
    ]


def test_exact_eleven_allowlist_and_order():
    declarations = build_function_declarations(_allowed_tools())
    assert [decl["name"] for decl in declarations] == list(ALLOWED_TOOLS)
    assert len(declarations) == 11


def test_unknown_tool_rejected():
    tools = _allowed_tools() + [_tool("evil_tool", {"type": "object", "properties": {}})]
    with pytest.raises(ToolNotAllowedError):
        build_function_declarations(tools)


def test_missing_tool_rejected():
    with pytest.raises(MissingToolsError):
        build_function_declarations(_allowed_tools()[:-1])


def test_required_fields_conversion():
    declarations = {decl["name"]: decl for decl in build_function_declarations(_allowed_tools())}
    assert declarations["add_to_cart"]["parameters"]["required"] == ["dish_id", "quantity"]
    assert declarations["update_cart_item"]["parameters"]["required"] == ["cart_item_id", "quantity"]
    assert declarations["remove_cart_item"]["parameters"]["required"] == ["cart_item_id"]
    assert declarations["clear_cart"]["parameters"]["required"] == []
    assert declarations["get_menu"]["parameters"]["required"] == ["restaurant_id"]
    assert declarations["place_order"]["parameters"]["required"] == ["preview_id", "confirm"]


def test_enum_conversion():
    declarations = {decl["name"]: decl for decl in build_function_declarations(_allowed_tools())}
    props = declarations["search_restaurants"]["parameters"]["properties"]
    assert props["diet"]["enum"] == ["veg", "eggetarian", "jain", "nonveg"]
    assert props["sort_by"]["enum"] == ["rating", "price", "eta"]


def test_array_conversion():
    declarations = {decl["name"]: decl for decl in build_function_declarations(_allowed_tools())}
    props = declarations["search_restaurants"]["parameters"]["properties"]
    assert props["allergens"]["type"] == "ARRAY"
    assert props["allergens"]["items"]["type"] == "STRING"
    assert props["exclude_allergens"]["items"]["type"] == "STRING"


def test_numeric_bounds():
    declarations = {decl["name"]: decl for decl in build_function_declarations(_allowed_tools())}
    add_props = declarations["add_to_cart"]["parameters"]["properties"]
    assert add_props["quantity"]["minimum"] == 1
    assert add_props["quantity"]["maximum"] == 20
    search_props = declarations["search_restaurants"]["parameters"]["properties"]
    assert search_props["max_spice_level"]["minimum"] == 0
    assert search_props["max_spice_level"]["maximum"] == 5
    assert search_props["limit"]["minimum"] == 1
    assert search_props["limit"]["maximum"] == 50


def test_unsupported_schema_features_preserved_in_description():
    declarations = {decl["name"]: decl for decl in build_function_declarations(_allowed_tools())}
    dish = declarations["add_to_cart"]["parameters"]["properties"]["dish_id"]
    assert "pattern" not in dish
    assert "pattern" in dish["description"]
    restaurant = declarations["get_menu"]["parameters"]["properties"]["restaurant_id"]
    assert "pattern" not in restaurant
    assert "pattern" in restaurant["description"]


def test_const_boolean_becomes_description_note():
    declarations = {decl["name"]: decl for decl in build_function_declarations(_allowed_tools())}
    confirm = declarations["place_order"]["parameters"]["properties"]["confirm"]
    assert confirm["type"] == "BOOLEAN"
    assert "enum" not in confirm
    assert "must equal" in confirm["description"]


def test_nullable_union_and_unsupported_keys():
    converted = _convert_schema(
        {
            "type": ["string", "null"],
            "description": "optional",
        }
    )
    assert converted["type"] == "STRING"
    assert converted["nullable"] is True

    converted = _convert_schema(
        {
            "type": "object",
            "properties": {
                "x": {
                    "type": "string",
                    "pattern": "^a",
                    "format": "uuid",
                    "oneOf": [{"type": "string"}],
                }
            },
            "additionalProperties": False,
        }
    )
    x = converted["properties"]["x"]
    assert "pattern" not in x
    assert "format" not in x
    assert "oneOf" not in x
    assert "pattern" in x["description"]
    assert "format" in x["description"]
    assert "oneOf" in x["description"]
    assert "additionalProperties" in converted["description"]


def test_convert_tool_rejects_unknown_directly():
    with pytest.raises(ToolNotAllowedError):
        convert_tool(_tool("not_allowed", {"type": "object", "properties": {}}))


def test_deterministic_output():
    first = build_function_declarations(_allowed_tools())
    second = build_function_declarations(_allowed_tools())
    assert first == second
