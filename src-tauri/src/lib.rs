mod files;
mod git_ops;
mod mcp;
mod network;
mod terminal;
mod wsl;
mod types;

use std::{
    collections::HashMap,
    sync::{atomic::Ordering, Arc},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;
use types::{ActivityEvent, AppState, Check, CompanionReply, ConversationMessage, ProviderInfo, Task, TaskData, TaskSnapshot};
use uuid::Uuid;

fn task(state: &State<'_, AppState>, id: &str) -> Result<Arc<Task>, String> {
    state.tasks.lock().map_err(|_| "Task state is unavailable.")?.get(id).cloned().ok_or_else(|| "Task not found.".into())
}

fn snapshot(task: &Task) -> Result<TaskSnapshot, String> {
    Ok(task.inner.lock().map_err(|_| "Task state is unavailable.")?.snapshot.clone())
}

fn utc_timestamp() -> String {
    let duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let seconds = duration.as_secs() as i64;
    let days = seconds.div_euclid(86_400);
    let day_seconds = seconds.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);
    let hour = day_seconds / 3_600;
    let minute = (day_seconds % 3_600) / 60;
    let second = day_seconds % 60;
    let millis = duration.subsec_millis();
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn push_activity(snapshot: &mut TaskSnapshot, phase: &str, message: &str) {
    const MAX_ACTIVITY: usize = 100;
    if snapshot.activity.len() == MAX_ACTIVITY {
        snapshot.activity.remove(0);
    }
    snapshot.activity.push(ActivityEvent {
        timestamp: utc_timestamp(),
        phase: phase.into(),
        message: message.into(),
    });
}

fn record_activity(task: &Task, phase: &str, message: &str) {
    if let Ok(mut state) = task.inner.lock() {
        push_activity(&mut state.snapshot, phase, message);
    }
}

fn fail(task: &Task, message: String) {
    if let Ok(mut state) = task.inner.lock() {
        if !task.cancelled.load(Ordering::SeqCst) {
            state.snapshot.status = "failed".into();
            state.snapshot.message = message;
            push_activity(&mut state.snapshot, "failure", "Task failed.");
        }
    }
}

#[tauri::command]
async fn choose_repo() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        rfd::FileDialog::new().set_title("Choose repository").pick_folder().map(|p| p.to_string_lossy().into_owned())
    }).await.map_err(|_| "Could not open the folder picker.".into())
}

#[tauri::command]
async fn save_credential(kind: String, value: String) -> Result<(), String> {
    let result = tauri::async_runtime::spawn_blocking(move || network::save(&kind, &value))
        .await.map_err(|_| "Could not save credential.".to_string())?;
    result.map_err(|_| "Could not save credential.".to_string())
}

#[tauri::command]
async fn credential_status() -> Result<HashMap<String, bool>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut status = HashMap::new();
        for kind in network::credential_kinds() {
            let configured = if *kind == "ollama" {
                true
            } else {
                network::credential(kind)?.is_some()
            };
            status.insert((*kind).to_string(), configured);
        }
        Ok(status)
    }).await.map_err(|_| "Could not read credential status.".to_string())?
}

#[tauri::command]
async fn provider_catalog() -> Result<Vec<ProviderInfo>, String> {
    tauri::async_runtime::spawn_blocking(network::provider_catalog)
        .await.map_err(|_| "Could not load provider catalog.".to_string())?
}

#[tauri::command]
async fn companion_reply(
    provider: String,
    model: String,
    messages: Vec<ConversationMessage>,
) -> Result<CompanionReply, String> {
    network::companion_reply(&provider, &model, &messages).await
}

#[tauri::command]
async fn fetch_issue(url: String) -> Result<types::Issue, String> {
    network::fetch_issue(&url).await
}

#[tauri::command]
async fn start_task(
    state: State<'_, AppState>,
    repo_path: String,
    instruction: String,
    files: Vec<String>,
    issue_url: Option<String>,
    provider: Option<String>,
    model: Option<String>,
) -> Result<TaskSnapshot, String> {
    if repo_path.is_empty() || repo_path.len() > 4096 { return Err("Invalid repository path.".into()); }
    if instruction.trim().is_empty() || instruction.len() > 64 * 1024 { return Err("Instruction must be nonempty and at most 64 KiB.".into()); }
    if files.is_empty() || files.len() > 50 { return Err("Select between 1 and 50 existing files.".into()); }
    for path in &files { git_ops::validate_path(path)?; }
    if issue_url.as_ref().is_some_and(|v| v.len() > 2048) { return Err("Issue URL is too long.".into()); }
    let provider = provider.unwrap_or_else(|| "openai".into());
    let model = match model {
        Some(model) => model,
        None => network::default_model(&provider).ok_or("Unsupported provider or model.")?.into(),
    };
    network::validate_provider_model(&provider, &model)?;
    let id = Uuid::new_v4().to_string();
    let initial = TaskSnapshot {
        id: id.clone(), repo_path: repo_path.clone(), worktree_path: String::new(),
        status: "starting".into(), message: "Preparing an isolated worktree.".into(),
        base_commit: String::new(), proposal_summary: String::new(), proposal_files: vec![], changed_files: vec![],
        diff: String::new(), command_summaries: vec![], checks: vec![], activity: vec![],
    };
    let mut initial = initial;
    push_activity(&mut initial, "task_start", "Task started.");
    let task = Arc::new(Task {
        inner: std::sync::Mutex::new(TaskData { snapshot: initial.clone(), prepared: None, changes: vec![], patch: vec![], applied_to_repo: false }),
        cancelled: std::sync::atomic::AtomicBool::new(false), notify: tokio::sync::Notify::new(),
    });
    {
        let mut tasks = state.tasks.lock().map_err(|_| "Task state is unavailable.")?;
        if tasks.len() >= 100 { return Err("Too many tasks in this session.".into()); }
        tasks.insert(id.clone(), task.clone());
    }
    tauri::async_runtime::spawn(async move {
        let work = tauri::async_runtime::spawn_blocking(move || git_ops::prepare(&repo_path, &files, &id)).await;
        let prepared = match work {
            Ok(Ok(p)) => p,
            Ok(Err(e)) => { fail(&task, e); return; }
            Err(_) => { fail(&task, "Could not prepare the task.".into()); return; }
        };
        {
            let mut data = match task.inner.lock() { Ok(d) => d, Err(_) => return };
            if task.cancelled.load(Ordering::SeqCst) { return; }
            push_activity(&mut data.snapshot, "worktree_prepared", "Isolated worktree prepared for selected files.");
            data.snapshot.repo_path = prepared.root.to_string_lossy().into_owned();
            data.snapshot.worktree_path = prepared.worktree.to_string_lossy().into_owned();
            data.snapshot.base_commit = prepared.base.clone();
            data.snapshot.status = "generating".into();
            data.snapshot.message = "Generating a proposal from the selected files.".into();
            data.snapshot.command_summaries = vec!["Prepared isolated detached Git worktree without checkout or hooks.".into()];
        }
        let issue = if let Some(url) = issue_url {
            let result = tokio::select! {
                _ = task.notify.notified() => return,
                result = network::fetch_issue(&url) => result,
            };
            match result {
                Ok(i) => {
                    record_activity(&task, "issue_fetched", "GitHub issue details fetched.");
                    Some(i)
                }
                Err(e) => { fail(&task, e); return; }
            }
        } else { None };
        if task.cancelled.load(Ordering::SeqCst) { return; }
        let request_task = task.clone();
        let complete_task = task.clone();
        let proposal = tokio::select! {
            _ = task.notify.notified() => return,
            result = network::generate(
                &provider,
                &model,
                &instruction,
                &prepared.inputs,
                issue.as_ref(),
                move || record_activity(&request_task, "provider_request_started", "Provider proposal request started."),
                move || record_activity(&complete_task, "provider_request_completed", "Provider proposal response received."),
            ) => result,
        };
        let proposal = match proposal { Ok(p) => p, Err(e) => { fail(&task, e); return; } };
        let (summary, changes, diff) = match git_ops::proposal(&prepared, proposal) {
            Ok(p) => p, Err(e) => { fail(&task, e); return; }
        };
        let mut data = match task.inner.lock() { Ok(d) => d, Err(_) => return };
        if task.cancelled.load(Ordering::SeqCst) { return; }
        data.snapshot.proposal_summary = summary;
        data.snapshot.proposal_files = changes.iter().map(|c| c.path.clone()).collect();
        data.snapshot.changed_files = data.snapshot.proposal_files.clone();
        data.snapshot.diff = diff;
        data.snapshot.status = "awaiting_approval".into();
        data.snapshot.message = "Review the proposed diff; approval changes only the isolated worktree.".into();
        push_activity(&mut data.snapshot, "proposal_validated", "Proposal passed server-side validation and awaits approval.");
        data.changes = changes;
        data.prepared = Some(prepared);
    });
    Ok(initial)
}

#[tauri::command]
async fn get_task(state: State<'_, AppState>, id: String) -> Result<TaskSnapshot, String> {
    snapshot(task(&state, &id)?.as_ref())
}

#[tauri::command]
async fn stop_task(state: State<'_, AppState>, id: String) -> Result<TaskSnapshot, String> {
    let task = task(&state, &id)?;
    let mut data = task.inner.lock().map_err(|_| "Task state is unavailable.")?;
    match data.snapshot.status.as_str() {
        "applying" => return Err("Wait for the current operation to finish before stopping.".into()),
        "failed" | "stopped" => return Ok(data.snapshot.clone()),
        _ => {}
    }
    task.cancelled.store(true, Ordering::SeqCst);
    task.notify.notify_one();
    push_activity(&mut data.snapshot, "stopped", "Task stopped by the user.");
    data.snapshot.status = "stopped".into();
    data.snapshot.message = "Task stopped. No further operations will run.".into();
    Ok(data.snapshot.clone())
}

#[tauri::command]
async fn apply_proposal(state: State<'_, AppState>, id: String) -> Result<TaskSnapshot, String> {
    let task = task(&state, &id)?;
    {
        let mut data = task.inner.lock().map_err(|_| "Task state is unavailable.")?;
        if data.snapshot.status != "awaiting_approval" { return Err("The task is not awaiting proposal approval.".into()); }
        push_activity(&mut data.snapshot, "user_approved", "User approved the proposal for isolated worktree application.");
        data.snapshot.status = "applying".into();
        data.snapshot.message = "Applying the approved proposal to the isolated worktree.".into();
    }
    let worker = task.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut data = worker.inner.lock().map_err(|_| "Task state is unavailable.")?;
        let patch = git_ops::apply(data.prepared.as_ref().ok_or("Task is not prepared.")?, &data.changes)?;
        data.patch = patch;
        data.snapshot.status = "ready".into();
        data.snapshot.message = "Changes staged in the isolated worktree. Review before applying to the repository.".into();
        data.snapshot.command_summaries.push("Applied approved replacements in worktree and staged exact changes without Git filters.".into());
        Ok::<_, String>(data.snapshot.clone())
    }).await.map_err(|_| "Could not apply proposal.".to_string())?;
    if let Err(e) = &result { fail(&task, e.clone()); }
    result
}

#[tauri::command]
async fn run_checks(state: State<'_, AppState>, id: String) -> Result<TaskSnapshot, String> {
    let task = task(&state, &id)?;
    {
        let mut data = task.inner.lock().map_err(|_| "Task state is unavailable.")?;
        if data.snapshot.status != "ready" { return Err("The approved worktree must be ready before running checks.".into()); }
        data.snapshot.status = "applying".into();
        data.snapshot.message = "Running safe Git whitespace checks.".into();
    }
    let worker = task.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut data = worker.inner.lock().map_err(|_| "Task state is unavailable.")?;
        let prep = data.prepared.as_ref().ok_or("Task is not prepared.")?;
        git_ops::verify(prep, &data.changes, &data.patch)?;
        let (passed, output) = git_ops::diff_check(prep)?;
        data.snapshot.checks = vec![Check { name: "git diff --check".into(), passed, output }];
        push_activity(&mut data.snapshot, "checks_complete", "Safe Git whitespace check completed.");
        data.snapshot.command_summaries.push("git diff --cached --check (no hooks, scripts, or external diffs)".into());
        data.snapshot.status = "ready".into();
        data.snapshot.message = if passed { "Safe check passed." } else { "Safe check found whitespace errors." }.into();
        Ok::<_, String>(data.snapshot.clone())
    }).await.map_err(|_| "Could not run checks.".to_string())?;
    if let Err(e) = &result { fail(&task, e.clone()); }
    result
}

#[tauri::command]
async fn apply_to_repo(state: State<'_, AppState>, id: String) -> Result<TaskSnapshot, String> {
    let task = task(&state, &id)?;
    {
        let mut data = task.inner.lock().map_err(|_| "Task state is unavailable.")?;
        if data.snapshot.status != "ready" || data.applied_to_repo { return Err("The approved worktree is not ready to apply to the repository.".into()); }
        data.snapshot.status = "applying".into();
        data.snapshot.message = "Checking the repository and applying the reviewed patch.".into();
    }
    let worker = task.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut data = worker.inner.lock().map_err(|_| "Task state is unavailable.")?;
        git_ops::apply_repo(data.prepared.as_ref().ok_or("Task is not prepared.")?, &data.changes, &data.patch)?;
        data.applied_to_repo = true;
        data.snapshot.status = "ready".into();
        data.snapshot.message = "Reviewed changes applied to the original repository; they remain unstaged.".into();
        push_activity(&mut data.snapshot, "applied_to_repo", "Reviewed patch applied to the original repository.");
        data.snapshot.command_summaries.push("Verified clean repository and matching HEAD; git apply --check then git apply.".into());
        Ok::<_, String>(data.snapshot.clone())
    }).await.map_err(|_| "Could not apply to repository.".to_string())?;
    if let Err(e) = &result { fail(&task, e.clone()); }
    result
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .manage(terminal::TerminalState::default())
        .manage(mcp::McpState::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                window.state::<terminal::TerminalState>().shutdown();
            }
        })
        .invoke_handler(tauri::generate_handler![choose_repo, save_credential, credential_status, provider_catalog, companion_reply, fetch_issue, start_task, get_task, stop_task, apply_proposal, run_checks, apply_to_repo, files::files_home, files::files_list, files::files_open, terminal::terminal_start, terminal::terminal_write, terminal::terminal_read, terminal::terminal_stop, mcp::mcp_list_servers, mcp::mcp_add_server, mcp::mcp_remove_server, mcp::mcp_connect_server, mcp::mcp_disconnect_server, mcp::mcp_call_tool, wsl::wsl_distributions, wsl::wsl_packages, wsl::wsl_package_action])
        .run(tauri::generate_context!())
        .expect("failed to run AgentOS");
}
