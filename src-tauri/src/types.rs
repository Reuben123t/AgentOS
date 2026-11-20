use serde::{de, Deserialize, Deserializer, Serialize};
use std::{collections::HashMap, path::PathBuf, sync::{atomic::AtomicBool, Arc, Mutex}};
use tokio::sync::Notify;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModel {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub models: Vec<ProviderModel>,
    pub requires_key: bool,
    pub configured: bool,
    pub local: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub timestamp: String,
    pub phase: String,
    pub message: String,
}

#[derive(Clone, PartialEq, Eq)]
pub enum ConversationRole {
    User,
    Assistant,
}

impl ConversationRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
        }
    }
}

impl<'de> Deserialize<'de> for ConversationRole {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        match String::deserialize(deserializer)?.as_str() {
            "user" => Ok(Self::User),
            "assistant" => Ok(Self::Assistant),
            _ => Err(de::Error::custom("conversation role must be user or assistant")),
        }
    }
}

impl Serialize for ConversationRole {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.as_str())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversationMessage {
    pub role: ConversationRole,
    pub content: String,
}

#[derive(Serialize)]
pub struct CompanionReply {
    pub content: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub passed: bool,
    pub output: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSnapshot {
    pub id: String,
    pub repo_path: String,
    pub worktree_path: String,
    pub status: String,
    pub message: String,
    pub base_commit: String,
    pub proposal_summary: String,
    pub proposal_files: Vec<String>,
    pub changed_files: Vec<String>,
    pub diff: String,
    pub command_summaries: Vec<String>,
    pub checks: Vec<Check>,
    pub activity: Vec<ActivityEvent>,
}

#[derive(Clone)]
pub struct InputFile {
    pub path: String,
    pub content: String,
    pub mode: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelProposal {
    pub summary: String,
    pub files: Vec<ModelFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelFile {
    pub path: String,
    pub action: String,
    pub content: Option<String>,
}

#[derive(Clone)]
pub struct Change {
    pub path: String,
    pub mode: String,
    pub content: Option<String>,
}

pub struct Prepared {
    pub root: PathBuf,
    pub git_dir: PathBuf,
    pub worktree: PathBuf,
    pub base: String,
    pub inputs: Vec<InputFile>,
}

pub struct TaskData {
    pub snapshot: TaskSnapshot,
    pub prepared: Option<Prepared>,
    pub changes: Vec<Change>,
    pub patch: Vec<u8>,
    pub applied_to_repo: bool,
}

pub struct Task {
    pub inner: Mutex<TaskData>,
    pub cancelled: AtomicBool,
    pub notify: Notify,
}

#[derive(Default)]
pub struct AppState {
    pub tasks: Mutex<HashMap<String, Arc<Task>>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub title: String,
    pub body: String,
    pub url: String,
    pub number: u64,
}
