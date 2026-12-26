from __future__ import annotations

from typing import Any


ALLOWED_TOOLS: tuple[str, ...] = (
    "get_delivery_location",
    "get_profile_preferences",
    "search_restaurants",
    "get_menu",
    "view_cart",
    "track_order",
    "list_addresses",
    "resolve_address",
    "add_to_cart",
    "update_cart_item",
    "remove_cart_item",
    "clear_cart",
    "save_address",
    "set_default_address",
    "update_profile_preferences",
    "preview_order",
    "place_order",
    "cancel_order",
)
_ALLOWED_SET = frozenset(ALLOWED_TOOLS)

_GEMINI_TYPES = {
    "string": "STRING",
    "integer": "INTEGER",
    "number": "NUMBER",
    "boolean": "BOOLEAN",
    "object": "OBJECT",
    "array": "ARRAY",
}

_UNSUPPORTED_KEYS = (
    "additionalProperties",
    "oneOf",
    "anyOf",
    "allOf",
    "not",
    "$ref",
    "definitions",
    "propertyNames",
    "contains",
    "uniqueItems",
    "dependencies",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
)


class GeminiSchemaError(Exception):
    pass


class ToolNotAllowedError(GeminiSchemaError):
    pass


class MissingToolsError(GeminiSchemaError):
    pass


def _tool_parts(tool: Any) -> tuple[str, str, dict[str, Any]]:
    if isinstance(tool, dict):
        name = tool.get("name")
        description = tool.get("description", "")
        schema = tool.get("inputSchema", tool.get("input_schema", {}))
    else:
        name = getattr(tool, "name", None)
        description = getattr(tool, "description", "") or ""
        schema = getattr(tool, "input_schema", None)
        if schema is None:
            schema = getattr(tool, "inputSchema", None)
    if not isinstance(name, str) or not name:
        raise GeminiSchemaError("Tool is missing a name")
    if not isinstance(schema, dict):
        schema = {}
    return name, str(description or ""), schema


def _gemini_type(raw_type: Any, schema: dict[str, Any]) -> str:
    if isinstance(raw_type, list):
        non_null = [t for t in raw_type if t != "null"]
        raw_type = non_null[0] if non_null else "object"
    if raw_type is None:
        if "properties" in schema or "required" in schema:
            return "OBJECT"
        if "items" in schema:
            return "ARRAY"
        return "STRING"
    return _GEMINI_TYPES.get(str(raw_type), "OBJECT")


def _unwrap_nullable_union(schema: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    for key in ("anyOf", "oneOf"):
        variants = schema.get(key)
        if not isinstance(variants, list):
            continue
        null_variants = [
            variant
            for variant in variants
            if isinstance(variant, dict) and variant.get("type") == "null"
        ]
        non_null_variants = [
            variant
            for variant in variants
            if isinstance(variant, dict) and variant.get("type") != "null"
        ]
        if null_variants and len(non_null_variants) == 1:
            base = dict(non_null_variants[0])
            for name, value in schema.items():
                if name in {"anyOf", "oneOf", "type"}:
                    continue
                if name in {"description", "default", "title"} or name not in base:
                    base[name] = value
            return base, True
    return schema, False


def _convert_schema(schema: Any) -> dict[str, Any]:
    if not isinstance(schema, dict):
        return {}

    schema, union_nullable = _unwrap_nullable_union(schema)
    notes: list[str] = []
    raw_type = schema.get("type")
    nullable = union_nullable
    if isinstance(raw_type, list):
        nullable = nullable or "null" in raw_type
        non_null = [t for t in raw_type if t != "null"]
        if len(non_null) != 1:
            notes.append(f"union type {raw_type!r} simplified")
        raw_type = non_null[0] if non_null else "object"

    gemini_type = _gemini_type(raw_type, schema)
    result: dict[str, Any] = {"type": gemini_type}

    description = schema.get("description")
    if isinstance(description, str) and description:
        result["description"] = description

    if nullable:
        result["nullable"] = True

    if "const" in schema:
        const = schema["const"]
        if gemini_type in {"STRING", "INTEGER", "NUMBER"} and isinstance(const, (str, int, float)) and not isinstance(const, bool):
            result["enum"] = [const]
        notes.append(f"must equal {const!r}")

    if "enum" in schema and "enum" not in result:
        enum = schema["enum"]
        if isinstance(enum, list):
            result["enum"] = list(enum)

    properties = schema.get("properties")
    if isinstance(properties, dict):
        result["properties"] = {key: _convert_schema(value) for key, value in properties.items()}
        required = schema.get("required")
        if isinstance(required, list):
            result["required"] = [str(item) for item in required]

    items = schema.get("items")
    if isinstance(items, dict):
        result["items"] = _convert_schema(items)

    for src, dst in (("minimum", "minimum"), ("maximum", "maximum")):
        value = schema.get(src)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            result[dst] = value

    for src, dst in (("minLength", "min_length"), ("maxLength", "max_length")):
        value = schema.get(src)
        if isinstance(value, int) and not isinstance(value, bool):
            result[dst] = value

    for src, dst in (("minItems", "min_items"), ("maxItems", "max_items")):
        value = schema.get(src)
        if isinstance(value, int) and not isinstance(value, bool):
            result[dst] = value

    for key in ("pattern", "format"):
        if key in schema:
            notes.append(f"{key}={schema[key]!r} enforced by server")

    for key in _UNSUPPORTED_KEYS:
        if key in schema:
            notes.append(f"{key} not expressible")

    if notes:
        suffix = "; ".join(notes)
        base = result.get("description", "")
        result["description"] = f"{base} ({suffix})" if base else f"Server-enforced: {suffix}"

    return result


def convert_tool(tool: Any) -> dict[str, Any]:
    name, description, schema = _tool_parts(tool)
    if name not in _ALLOWED_SET:
        raise ToolNotAllowedError(f"Tool '{name}' is not in the allowed set")
    parameters = _convert_schema(schema)
    if parameters.get("type") != "OBJECT":
        parameters = {"type": "OBJECT", "properties": parameters.get("properties", {}), **({"required": parameters["required"]} if "required" in parameters else {})}
    return {
        "name": name,
        "description": description,
        "parameters": parameters,
    }


def build_function_declarations(tools: list[Any], *, require_complete: bool = True) -> list[dict[str, Any]]:
    declarations = [convert_tool(tool) for tool in tools]
    seen = [decl["name"] for decl in declarations]
    if require_complete:
        missing = [name for name in ALLOWED_TOOLS if name not in seen]
        if missing:
            raise MissingToolsError(f"Missing required tools: {', '.join(missing)}")
    order = {name: index for index, name in enumerate(ALLOWED_TOOLS)}
    return sorted(declarations, key=lambda decl: order.get(decl["name"], len(order)))
