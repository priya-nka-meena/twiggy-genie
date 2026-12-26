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
        _tool("get_delivery_location", {"type": "object", "properties": {}, "required": []}, "Get delivery location"),
        _tool("get_profile_preferences", {"type": "object", "properties": {}, "required": []}, "Get profile preferences"),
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
        _tool("list_addresses", {"type": "object", "properties": {}, "required": []}, "List addresses"),
        _tool(
            "resolve_address",
            {
                "type": "object",
                "properties": {
                    "address_line": {"type": "string"},
                    "city": {"type": "string"},
                    "label": {"type": "string"},
                },
                "required": ["address_line", "city"],
            },
            "Resolve address",
        ),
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
        _tool(
            "save_address",
            {
                "type": "object",
                "properties": {
                    "confirm": {"type": "boolean", "const": True},
                    "address_id": {"type": "string"},
                    "label": {"type": "string"},
                    "city": {"type": "string"},
                    "address_line": {"type": "string"},
                    "is_default": {"type": "boolean"},
                },
                "required": ["confirm"],
            },
            "Save address",
        ),
        _tool(
            "set_default_address",
            {
                "type": "object",
                "properties": {"address_id": {"type": "string"}},
                "required": ["address_id"],
            },
            "Set default address",
        ),
        _tool(
            "update_profile_preferences",
            {
                "type": "object",
                "properties": {
                    "diet": {"anyOf": [{"type": "string", "enum": ["jain", "veg", "eggetarian", "nonveg"]}, {"type": "null"}], "default": None},
                    "allergens": {"anyOf": [{"type": "array", "items": {"type": "string", "enum": ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]}}, {"type": "null"}], "default": None},
                    "add_allergens": {"anyOf": [{"type": "array", "items": {"type": "string", "enum": ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]}}, {"type": "null"}], "default": None},
                    "remove_allergens": {"anyOf": [{"type": "array", "items": {"type": "string", "enum": ["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]}}, {"type": "null"}], "default": None},
                    "budget_inr": {"anyOf": [{"type": "number", "exclusiveMinimum": 0}, {"type": "null"}], "default": None},
                    "clear_budget": {"type": "boolean", "default": False},
                    "max_spice_level": {"anyOf": [{"type": "integer", "minimum": 0, "maximum": 5}, {"type": "null"}], "default": None},
                    "clear_max_spice": {"type": "boolean", "default": False},
                },
                "required": [],
            },
            "Update profile preferences",
        ),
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


def test_exact_sixteen_allowlist_and_order():
    declarations = build_function_declarations(_allowed_tools())
    assert [decl["name"] for decl in declarations] == list(ALLOWED_TOOLS)
    assert len(declarations) == 18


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


def test_nullable_anyof_union_preserves_types_and_enums():
    boolean = _convert_schema(
        {"anyOf": [{"type": "boolean"}, {"type": "null"}], "default": None, "description": "veg"}
    )
    assert boolean["type"] == "BOOLEAN"
    assert boolean["nullable"] is True
    assert "anyOf" not in boolean

    enum = _convert_schema(
        {"anyOf": [{"type": "string", "enum": ["veg", "jain"]}, {"type": "null"}], "default": None}
    )
    assert enum["type"] == "STRING"
    assert enum["enum"] == ["veg", "jain"]
    assert enum["nullable"] is True

    array = _convert_schema(
        {
            "anyOf": [
                {"type": "array", "items": {"type": "string", "enum": ["peanut"]}},
                {"type": "null"},
            ],
            "default": None,
        }
    )
    assert array["type"] == "ARRAY"
    assert array["items"]["enum"] == ["peanut"]
    assert array["nullable"] is True


def test_convert_tool_rejects_unknown_directly():
    with pytest.raises(ToolNotAllowedError):
        convert_tool(_tool("not_allowed", {"type": "object", "properties": {}}))


def test_deterministic_output():
    first = build_function_declarations(_allowed_tools())
    second = build_function_declarations(_allowed_tools())
    assert first == second
