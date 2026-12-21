use super::*;

/// One native selector. Effort choices are separate, never multiplied into
/// synthetic identifiers. Older ACP peers can supply only a flat list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
}

fn string(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn list(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn choices(option: &Value) -> impl Iterator<Item = &Value> {
    list(&option["options"]).flat_map(|item| {
        item["options"]
            .as_array()
            .map_or_else(|| std::slice::from_ref(item), Vec::as_slice)
    })
}

fn options<'a>(data: &'a Value, field: &'a str) -> impl Iterator<Item = &'a Value> {
    list(&data["configOptions"]).filter(move |o| o["id"] == field || o["category"] == field)
}

fn unique<'a>(values: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    values
        .filter(|s| seen.insert(*s))
        .map(str::to_owned)
        .collect()
}

fn split_level(selector: &str) -> Option<(&str, &str)> {
    let (name, level) = selector.rsplit_once('-')?;
    matches!(
        level,
        "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    )
    .then_some((name, level))
}

impl Model {
    /// Normalize entries returned by [Client::models].
    pub fn from_codex(entries: &[Value]) -> Vec<Self> {
        entries
            .iter()
            .filter(|item| item["hidden"] != true)
            .filter_map(|item| {
                let id = string(&item["model"]).or_else(|| string(&item["id"]))?;
                let name = string(&item["displayName"])
                    .or_else(|| string(&item["name"]))
                    .unwrap_or(id);
                let efforts = unique(
                    list(&item["supportedReasoningEfforts"])
                        .filter_map(|e| string(&e["reasoningEffort"]).or_else(|| string(e))),
                );
                Some(Self {
                    id: id.into(),
                    name: name.into(),
                    efforts,
                    default_effort: string(&item["defaultReasoningEffort"]).map(str::to_owned),
                })
            })
            .collect()
    }

    /// Normalize a session/new reply, including grouped config options.
    pub fn from_acp(data: &Value) -> Vec<Self> {
        let mut seen = HashSet::new();
        let mut collect = |choice: &Value, id: &str, levels: &[String], default: Option<&str>| {
            if !seen.insert(id.to_owned()) {
                return None;
            }
            let independent = !levels.is_empty() && split_level(id).is_none();
            Some(Self {
                id: id.into(),
                name: string(&choice["name"]).unwrap_or(id).into(),
                efforts: if independent {
                    levels.to_vec()
                } else {
                    Vec::new()
                },
                default_effort: default.filter(|_| independent).map(str::to_owned),
            })
        };
        let legacy: Vec<_> = list(&data["models"]["availableModels"])
            .filter_map(|row| collect(row, string(&row["modelId"])?, &[], None))
            .collect();
        if !legacy.is_empty() {
            return legacy;
        }
        let thought = options(data, "thought_level")
            .next()
            .unwrap_or(&Value::Null);
        let levels = unique(choices(thought).filter_map(|c| string(&c["value"])));
        let default = string(&thought["currentValue"]);
        options(data, "model")
            .flat_map(choices)
            .filter_map(|row| collect(row, string(&row["value"])?, &levels, default))
            .collect()
    }
}

fn accepts(reply: &Value, id: &str, requested: &str) -> bool {
    if id == "model"
        && let Some(actual) = string(&reply["models"]["currentModelId"])
    {
        return actual == requested;
    }
    !reply["configOptions"].is_array()
        || options(reply, id).any(|item| item["currentValue"] == requested)
}

// Older peers reject optional config methods. A transport failure must always
// propagate with its original runtime_exited classification.
fn optional(reply: Result<Value>) -> Result<Option<Value>> {
    match reply {
        Err(Error::Protocol(_)) => Ok(None),
        other => other.map(Some),
    }
}

impl AcpSession<'_> {
    async fn select(&self, id: &str, value: &str) -> Result<Option<Value>> {
        let key = options(self.metadata(), id)
            .next()
            .and_then(|o| string(&o["id"]))
            .unwrap_or(id);
        optional(self.set_config_option(key, value).await)
    }

    pub(super) async fn configure(&self, agent: Agent, prompt: Prompt<'_>) -> Result<()> {
        let mut effort = prompt.effort;
        let mut split = false;
        let mut applied = true;
        if let Some(model) = prompt.model {
            let answer = self.select("model", model).await?;
            applied = answer.as_ref().is_some_and(|r| accepts(r, "model", model))
                || optional(self.set_model(model).await)?
                    .is_some_and(|r| accepts(&r, "model", model));
            if !applied && let Some((family, level)) = split_level(model) {
                let menu = answer
                    .as_ref()
                    .filter(|v| v["configOptions"].is_array())
                    .unwrap_or(self.metadata());
                let mut names = options(menu, "model")
                    .flat_map(choices)
                    .filter_map(|v| string(&v["value"]));
                if names.any(|s| s == family) {
                    applied = self
                        .select("model", family)
                        .await?
                        .is_some_and(|r| accepts(&r, "model", family));
                    effort = effort.or(Some(level));
                    split = true;
                }
            }
        }
        if applied && let Some(level) = effort {
            let receipt = self.select("thought_level", level).await?;
            if split {
                applied = receipt.is_some_and(|r| accepts(&r, "thought_level", level));
            }
        }
        if !applied
            && agent == Agent::Antigravity
            && let Some(model) = prompt.model
        {
            return Err(Error::unconfirmed_model(model, None, None));
        }
        Ok(())
    }
}
