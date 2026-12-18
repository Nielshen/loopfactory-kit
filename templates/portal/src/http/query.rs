//! A route's query string as one of `crates/api`'s query types.
//!
//! `application/x-www-form-urlencoded` pairs, decoded once (`+` is a
//! space), become the type through serde, so its `deny_unknown_fields`
//! refuses an unknown parameter and a parameter given twice is refused as
//! a duplicate; then `garde` checks the values. Either failure is
//! `invalid` (400) with the fields named. The client's text never reaches
//! the answer: a parameter serde refuses is reported as `query`, with a
//! constant message.
//!
//! Only what the API's query types use is understood: strings, `u32`,
//! `Option`, string newtypes and unit enums. axum's own `Query` extractor
//! would need `serde_urlencoded`, which is not on the curated list.

use std::collections::BTreeMap;

use garde::Validate;
use portal_api::ErrorCode;
use serde::de::value::{Error as DeError, MapDeserializer};
use serde::de::{DeserializeOwned, Error as _, IntoDeserializer, Visitor};
use serde::{Deserializer, forward_to_deserialize_any};

use super::error::ApiError;
use super::static_files::percent_decode;

/// The query `query` as `T`, checked; `invalid` otherwise.
pub fn parse<T>(query: Option<&str>) -> Result<T, ApiError>
where
    T: DeserializeOwned + Validate<Context = ()>,
{
    let Some(pairs) = pairs(query.unwrap_or_default()) else {
        return Err(invalid(BTreeMap::from([query_field()])));
    };
    let value = T::deserialize(MapDeserializer::<_, DeError>::new(
        pairs.into_iter().map(|(key, value)| (key, Text(value))),
    ))
    .map_err(|_unparsed| invalid(BTreeMap::from([query_field()])))?;
    value.validate().map_err(|report| {
        invalid(
            report
                .iter()
                .map(|(path, error)| (path.to_string(), error.message().to_owned()))
                .collect(),
        )
    })?;
    Ok(value)
}

fn query_field() -> (String, String) {
    (
        "query".to_owned(),
        "a parameter is unknown, repeated or malformed".to_owned(),
    )
}

fn invalid(fields: BTreeMap<String, String>) -> ApiError {
    ApiError::new(ErrorCode::Invalid, "invalid request")
        .with_fields(fields)
        .with_cause("query")
}

/// The decoded pairs, in order; `None` when one does not decode.
fn pairs(query: &str) -> Option<Vec<(String, String)>> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            Some((decode(key)?, decode(value)?))
        })
        .collect()
}

fn decode(raw: &str) -> Option<String> {
    percent_decode(&raw.replace('+', " "))
}

/// One parameter's value, deserialised as the field's type asks.
struct Text(String);

impl IntoDeserializer<'_, DeError> for Text {
    type Deserializer = Self;

    fn into_deserializer(self) -> Self {
        self
    }
}

impl<'de> Deserializer<'de> for Text {
    type Error = DeError;

    fn deserialize_any<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, DeError> {
        visitor.visit_string(self.0)
    }

    fn deserialize_option<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, DeError> {
        visitor.visit_some(self)
    }

    fn deserialize_u32<V: Visitor<'de>>(self, visitor: V) -> Result<V::Value, DeError> {
        // Decimal digits only: no sign, no blank.
        let digits = !self.0.is_empty() && self.0.bytes().all(|b| b.is_ascii_digit());
        match self.0.parse::<u32>() {
            Ok(number) if digits => visitor.visit_u32(number),
            _ => Err(DeError::custom("not a number")),
        }
    }

    fn deserialize_newtype_struct<V: Visitor<'de>>(
        self,
        _name: &'static str,
        visitor: V,
    ) -> Result<V::Value, DeError> {
        visitor.visit_newtype_struct(self)
    }

    fn deserialize_enum<V: Visitor<'de>>(
        self,
        _name: &'static str,
        _variants: &'static [&'static str],
        visitor: V,
    ) -> Result<V::Value, DeError> {
        visitor.visit_enum(self.0.into_deserializer())
    }

    forward_to_deserialize_any! {
        bool i8 i16 i32 i64 i128 u8 u16 u64 u128 f32 f64 char str string
        bytes byte_buf unit unit_struct seq tuple tuple_struct map struct
        identifier ignored_any
    }
}

#[cfg(test)]
mod tests {
    use portal_api::{Cursor, DeploymentsQuery, MonitoringQuery, MonitoringRange};

    use super::*;

    fn fields(error: &ApiError) -> String {
        let body = String::from_utf8(error.envelope("r")).unwrap();
        assert!(body.contains("\"code\":\"invalid\""), "{body}");
        body
    }

    #[test]
    fn a_query_becomes_its_type() {
        let q: MonitoringQuery = parse(Some("env=prod&range=24h")).unwrap();
        assert_eq!(q.env, "prod");
        assert_eq!(q.range, MonitoringRange::OneDay);
        let q: DeploymentsQuery = parse(Some("after=a%2Bb%3D&limit=7&env=pr-141")).unwrap();
        assert_eq!(q.after, Some(Cursor::from("a+b=")));
        assert_eq!(q.limit, Some(7));
        assert_eq!(q.env.as_deref(), Some("pr-141"));
        let q: DeploymentsQuery = parse(None).unwrap();
        assert_eq!(q, DeploymentsQuery::default());
        let q: DeploymentsQuery = parse(Some("&&")).unwrap();
        assert_eq!(q, DeploymentsQuery::default());
    }

    #[test]
    fn an_unknown_repeated_or_malformed_parameter_is_invalid() {
        for bad in [
            "env=prod&range=1h&x=1",
            "env=prod&env=dev&range=1h",
            "env=prod&range=2h",
            "env=prod",
            "env=prod&range=1h&%zz=1",
        ] {
            let error = parse::<MonitoringQuery>(Some(bad)).unwrap_err();
            let body = fields(&error);
            assert!(body.contains("\"query\""), "{bad}: {body}");
            assert!(!body.contains("2h") && !body.contains("\"x\""), "{body}");
        }
        for bad in [
            "limit=-1",
            "limit=+1",
            "limit=1.0",
            "limit=",
            "limit=99999999999",
        ] {
            assert!(parse::<DeploymentsQuery>(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn garde_names_the_field() {
        let error = parse::<DeploymentsQuery>(Some("limit=101")).unwrap_err();
        assert!(fields(&error).contains("\"limit\""));
        let error = parse::<MonitoringQuery>(Some("env=Prod&range=1h")).unwrap_err();
        assert!(fields(&error).contains("\"env\""));
    }
}
