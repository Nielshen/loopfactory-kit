//! The error envelope on the wire.

use std::collections::BTreeMap;

use portal_api::{ErrorBody, ErrorCode, ErrorEnvelope};
use serde_json::json;

#[test]
fn the_envelope_has_the_documented_shape() {
    let envelope = ErrorEnvelope {
        error: ErrorBody {
            code: ErrorCode::Invalid,
            message: "invalid request".into(),
            fields: Some(BTreeMap::from([("title".into(), "too long".into())])),
            request_id: "0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1b".into(),
        },
    };
    let wire = serde_json::to_value(&envelope).unwrap();
    assert_eq!(
        wire,
        json!({ "error": {
            "code": "invalid",
            "message": "invalid request",
            "fields": { "title": "too long" },
            "requestId": "0190a0b1-c2d3-7e4f-8a5b-6c7d8e9f0a1b",
        }})
    );
    let back: ErrorEnvelope = serde_json::from_value(wire).unwrap();
    assert_eq!(back, envelope);
}

#[test]
fn fields_are_absent_not_null_when_there_are_none() {
    let body = ErrorBody {
        code: ErrorCode::NotFound,
        message: "no such route".into(),
        fields: None,
        request_id: "r".into(),
    };
    let wire = serde_json::to_value(&body).unwrap();
    assert_eq!(wire.get("fields"), None);
    let back: ErrorBody = serde_json::from_value(wire).unwrap();
    assert_eq!(back, body);
}

#[test]
fn the_code_list_is_closed_and_kebab_case() {
    let wire: Vec<String> = ErrorCode::ALL
        .iter()
        .map(|code| {
            serde_json::to_value(code)
                .unwrap()
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(
        wire,
        [
            "unauthenticated",
            "forbidden",
            "not-found",
            "invalid",
            "conflict",
            "rate-limited",
            "timeout",
            "unavailable",
            "internal",
            "gone",
        ]
    );
    for code in ErrorCode::ALL {
        assert_eq!(serde_json::to_value(code).unwrap(), code.as_str());
    }
    assert!(serde_json::from_value::<ErrorCode>(json!("teapot")).is_err());
}

#[test]
fn each_code_maps_back_from_its_status() {
    for code in ErrorCode::ALL {
        assert_eq!(ErrorCode::for_status(code.status()), code, "{code:?}");
    }
    for (status, code) in [
        (405, ErrorCode::Invalid),
        (413, ErrorCode::Invalid),
        (415, ErrorCode::Invalid),
        (422, ErrorCode::Invalid),
        (412, ErrorCode::Conflict),
        (502, ErrorCode::Unavailable),
        (501, ErrorCode::Internal),
    ] {
        assert_eq!(ErrorCode::for_status(status), code, "{status}");
    }
}
