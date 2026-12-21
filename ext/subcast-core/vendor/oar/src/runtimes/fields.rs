use serde_json::Value;

pub(crate) fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key)?.as_str().map(str::to_owned)
}
pub(crate) fn key<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}
pub(crate) fn identifier(id: &Value) -> String {
    if let Some(s) = id.as_str() {
        s.into()
    } else {
        id.to_string()
    }
}
