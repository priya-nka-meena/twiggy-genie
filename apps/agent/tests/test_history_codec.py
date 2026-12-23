import json

import pytest
from google.genai import types

from twiggy_agent.history_codec import (
    content_to_payload,
    contents_to_payloads,
    payload_to_content,
    payloads_to_contents,
)


def test_content_to_payload_round_trip_text():
    content = types.Content(role="user", parts=[types.Part.from_text(text="make it two")])

    payload = content_to_payload(content)

    assert payload == {"role": "user", "parts": [{"text": "make it two"}]}
    json.dumps(payload)
    restored = payload_to_content(payload)
    assert restored.role == "user"
    assert restored.parts[0].text == "make it two"


def test_content_to_payload_round_trip_function_call_and_response():
    model_content = types.Content(
        role="model",
        parts=[
            types.Part.from_function_call(name="view_cart", args={"city": "Pune"}),
            types.Part.from_text(text="Checking your cart."),
        ],
    )
    user_content = types.Content(
        role="user",
        parts=[
            types.Part.from_function_response(
                name="view_cart",
                response={"ok": True, "items": []},
            )
        ],
    )

    payloads = contents_to_payloads([model_content, user_content])

    assert [payload["role"] for payload in payloads] == ["model", "user"]
    assert payloads[0]["parts"][0]["function_call"]["name"] == "view_cart"
    assert payloads[0]["parts"][0]["function_call"]["args"] == {"city": "Pune"}
    assert payloads[0]["parts"][1]["text"] == "Checking your cart."
    assert payloads[1]["parts"][0]["function_response"]["name"] == "view_cart"
    assert payloads[1]["parts"][0]["function_response"]["response"] == {"ok": True, "items": []}
    for payload in payloads:
        json.dumps(payload)

    restored = payloads_to_contents(payloads)
    assert restored[0].role == "model"
    assert restored[0].parts[0].function_call.name == "view_cart"
    assert restored[0].parts[0].function_call.args == {"city": "Pune"}
    assert restored[1].parts[0].function_response.response == {"ok": True, "items": []}


def test_payload_to_content_rejects_invalid_payloads():
    with pytest.raises(ValueError):
        payload_to_content({"role": "assistant", "parts": [{"text": "hi"}]})
    with pytest.raises(ValueError):
        payload_to_content({"role": "user", "parts": []})
    with pytest.raises(ValueError):
        payload_to_content("not-a-dict")


def test_content_to_payload_rejects_missing_role():
    with pytest.raises(ValueError):
        content_to_payload({"parts": [{"text": "hi"}]})
