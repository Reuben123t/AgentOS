use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender},
        Arc, Mutex, RwLock, TryLockError,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::State;
use uuid::Uuid;

const MAX_SERVERS: usize = 20;
const MAX_ARGS: usize = 32;
const MAX_ARG_BYTES: usize = 4096;
const MAX_NAME_BYTES: usize = 128;
const MAX_TOOL_NAME_BYTES: usize = 256;
const MAX_TOOL_DESCRIPTION_BYTES: usize = 4096;
const MAX_TOOLS: usize = 100;
const MAX_TOOL_PAGES: usize = 100;
const MAX_TOOL_INPUT_BYTES: usize = 128 * 1024;
const MAX_TOOL_OUTPUT_BYTES: usize = 512 * 1024;
const MAX_FRAME_BYTES: usize = MAX_TOOL_OUTPUT_BYTES + 64 * 1024;
const MAX_HEADER_BYTES: usize = 8 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct McpToolSummary {
    pub name: String,
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct McpServerSummary {
    pub id: String,
    pub name: String,
    pub executable: String,
    pub connected: bool,
    pub tools: Vec<McpToolSummary>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct McpToolResult {
    pub output: Value,
}

/// In-memory MCP service registry. Server configurations are intentionally not persisted.
pub struct McpState {
    inner: Arc<Mutex<McpInner>>,
}

impl Default for McpState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(McpInner::default())),
        }
    }
}

#[derive(Default)]
struct McpInner {
    servers: HashMap<String, Arc<ServerRecord>>,
}

struct ServerRecord {
    id: String,
    name: String,
    executable: String,
    executable_path: PathBuf,
    args: Vec<String>,
    removed: AtomicBool,
    connected: Arc<AtomicBool>,
    tools: Arc<RwLock<Vec<McpToolSummary>>>,
    connection: Mutex<Option<Connection>>,
    process: Mutex<Option<Arc<Mutex<Child>>>>,
    next_request_id: AtomicU64,
}

impl ServerRecord {
    fn summary(&self) -> McpServerSummary {
        let tools = self
            .tools
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        McpServerSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            executable: self.executable.clone(),
            connected: self.connected.load(Ordering::SeqCst),
            tools,
        }
    }

    fn clear_tools(&self) {
        self.tools
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
    }

    fn set_process(&self, child: Arc<Mutex<Child>>) -> Result<(), String> {
        let mut process = self
            .process
            .lock()
            .map_err(|_| "MCP server state is unavailable.")?;
        *process = Some(child);
        Ok(())
    }

    fn kill_running_process(&self) {
        let process = self
            .process
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(child) = process {
            kill_and_wait(&child);
        }
    }

    fn disconnect(&self) {
        self.connected.store(false, Ordering::SeqCst);
        self.clear_tools();
        self.kill_running_process();
        let connection = self
            .connection
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        drop(connection);
        self.connected.store(false, Ordering::SeqCst);
        self.clear_tools();
    }

    fn shutdown(&self) {
        self.removed.store(true, Ordering::SeqCst);
        self.disconnect();
    }

    fn allocate_request_id(&self) -> Result<u64, String> {
        self.next_request_id
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |current| {
                current.checked_add(1)
            })
            .map_err(|_| "MCP request ID space is exhausted.".to_string())
    }
}

impl Drop for McpState {
    fn drop(&mut self) {
        let records = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .servers
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for record in records {
            record.shutdown();
        }
    }
}

/// Lists configurations known to this app instance. It does not probe child processes.
#[tauri::command]
pub fn mcp_list_servers(state: State<'_, McpState>) -> Vec<McpServerSummary> {
    let records = state
        .inner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .servers
        .values()
        .cloned()
        .collect::<Vec<_>>();
    let mut summaries = records.iter().map(|record| record.summary()).collect::<Vec<_>>();
    summaries.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    summaries
}

#[tauri::command]
pub async fn mcp_add_server(
    state: State<'_, McpState>,
    name: String,
    executable: String,
    args: Vec<String>,
    trust_confirmed: bool,
) -> Result<McpServerSummary, String> {
    let inner = state.inner().inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        add_server(inner, name, executable, args, trust_confirmed)
    })
    .await
    .map_err(|_| "Could not add the MCP server.".to_string())?
}

#[tauri::command]
pub async fn mcp_remove_server(
    state: State<'_, McpState>,
    id: String,
) -> Result<(), String> {
    let inner = state.inner().inner.clone();
    tauri::async_runtime::spawn_blocking(move || remove_server(&inner, &id))
        .await
        .map_err(|_| "Could not remove the MCP server.".to_string())?
}

#[tauri::command]
pub async fn mcp_connect_server(
    state: State<'_, McpState>,
    id: String,
) -> Result<McpServerSummary, String> {
    let record = find_server(&state.inner().inner, &id)?;
    tauri::async_runtime::spawn_blocking(move || connect_server(record))
        .await
        .map_err(|_| "Could not connect to the MCP server.".to_string())?
}

#[tauri::command]
pub async fn mcp_disconnect_server(
    state: State<'_, McpState>,
    id: String,
) -> Result<(), String> {
    let record = find_server(&state.inner().inner, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if record.removed.load(Ordering::SeqCst) {
            return Err("MCP server not found.".into());
        }
        record.disconnect();
        Ok(())
    })
        .await
        .map_err(|_| "Could not disconnect the MCP server.".to_string())?
}

#[tauri::command]
pub async fn mcp_call_tool(
    state: State<'_, McpState>,
    id: String,
    tool: String,
    arguments: Value,
    approved: bool,
) -> Result<McpToolResult, String> {
    require_call_approval(approved)?;
    let encoded_arguments = serde_json::to_vec(&arguments)
        .map_err(|_| "Tool arguments are not valid JSON.")?;
    if encoded_arguments.len() > MAX_TOOL_INPUT_BYTES {
        return Err("Tool arguments exceed 128 KiB.".into());
    }
    let record = find_server(&state.inner().inner, &id)?;
    if tool.is_empty() || tool.len() > MAX_TOOL_NAME_BYTES {
        return Err("Invalid MCP tool name.".into());
    }

    let advertised = record
        .tools
        .read()
        .map_err(|_| "MCP server state is unavailable.")?
        .iter()
        .any(|listed| listed.name == tool);
    if !advertised {
        return Err("The requested tool is not advertised by this MCP server.".into());
    }

    tauri::async_runtime::spawn_blocking(move || {
        if record.removed.load(Ordering::SeqCst) {
            return Err("MCP server not found.".into());
        }
        let mut slot = match record.connection.try_lock() {
            Ok(slot) => slot,
            Err(TryLockError::WouldBlock) => return Err("MCP server is busy.".into()),
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        };
        if record.removed.load(Ordering::SeqCst) {
            return Err("MCP server not found.".into());
        }
        let connection = slot
            .as_mut()
            .ok_or("MCP server is not connected.")?;
        let request_id = record.allocate_request_id()?;
        let params = json!({ "name": tool, "arguments": arguments });
        match connection.request(request_id, "tools/call", params) {
            Ok(output) => {
                let output_size = serde_json::to_vec(&output)
                    .map_err(|_| "MCP tool output is not valid JSON.")?
                    .len();
                if output_size > MAX_TOOL_OUTPUT_BYTES {
                    return Err("MCP tool output exceeds 512 KiB.".into());
                }
                Ok(McpToolResult { output })
            }
            Err(RequestFailure::Remote(message)) => Err(message),
            Err(RequestFailure::Transport(message)) => {
                let connection = slot.take();
                drop(connection);
                record.connected.store(false, Ordering::SeqCst);
                record.clear_tools();
                record.kill_running_process();
                Err(message)
            }
        }
    })
    .await
    .map_err(|_| "MCP tool call failed.".to_string())?
}

fn add_server(
    inner: Arc<Mutex<McpInner>>,
    name: String,
    executable: String,
    args: Vec<String>,
    trust_confirmed: bool,
) -> Result<McpServerSummary, String> {
    if !trust_confirmed {
        return Err("Confirm that you trust this executable to run as your Windows account.".into());
    }
    let name = validate_server_name(&name)?;
    let executable_path = validate_executable(&executable)?;
    validate_args(&args)?;

    let mut state = inner.lock().map_err(|_| "MCP server state is unavailable.")?;
    if state.servers.len() >= MAX_SERVERS {
        return Err("At most 20 MCP servers may be configured.".into());
    }
    if state
        .servers
        .values()
        .any(|server| server.name.eq_ignore_ascii_case(&name))
    {
        return Err("An MCP server with this name already exists.".into());
    }

    let record = Arc::new(ServerRecord {
        id: Uuid::new_v4().to_string(),
        name,
        executable,
        executable_path,
        args,
        removed: AtomicBool::new(false),
        connected: Arc::new(AtomicBool::new(false)),
        tools: Arc::new(RwLock::new(Vec::new())),
        connection: Mutex::new(None),
        process: Mutex::new(None),
        next_request_id: AtomicU64::new(1),
    });
    state.servers.insert(record.id.clone(), record.clone());
    Ok(record.summary())
}

fn remove_server(inner: &Arc<Mutex<McpInner>>, id: &str) -> Result<(), String> {
    let record = {
        let mut state = inner.lock().map_err(|_| "MCP server state is unavailable.")?;
        let record = state.servers.get(id).cloned().ok_or("MCP server not found.")?;
        record.removed.store(true, Ordering::SeqCst);
        state.servers.remove(id);
        record
    };
    record.shutdown();
    Ok(())
}

fn find_server(inner: &Arc<Mutex<McpInner>>, id: &str) -> Result<Arc<ServerRecord>, String> {
    if id.is_empty() || id.len() > 64 {
        return Err("MCP server not found.".into());
    }
    let record = inner
        .lock()
        .map_err(|_| "MCP server state is unavailable.")?
        .servers
        .get(id)
        .cloned()
        .ok_or("MCP server not found.")?;
    if record.removed.load(Ordering::SeqCst) {
        return Err("MCP server not found.".into());
    }
    Ok(record)
}

fn connect_server(record: Arc<ServerRecord>) -> Result<McpServerSummary, String> {
    if record.removed.load(Ordering::SeqCst) {
        return Err("MCP server not found.".into());
    }
    let mut slot = match record.connection.try_lock() {
        Ok(slot) => slot,
        Err(TryLockError::WouldBlock) => return Err("MCP server is busy.".into()),
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
    };
    if record.removed.load(Ordering::SeqCst) {
        return Err("MCP server not found.".into());
    }
    if slot.is_some() && record.connected.load(Ordering::SeqCst) {
        return Ok(record.summary());
    }
    let stale = slot.take();
    drop(stale);
    record.kill_running_process();
    record.connected.store(false, Ordering::SeqCst);
    record.clear_tools();

    let mut connection = Connection::spawn(
        &record.executable_path,
        &record.args,
        record.connected.clone(),
        record.tools.clone(),
    )?;
    if let Err(error) = record.set_process(connection.child.clone()) {
        drop(connection);
        return Err(error);
    }
    if record.removed.load(Ordering::SeqCst) {
        record.kill_running_process();
        drop(connection);
        return Err("MCP server not found.".into());
    }

    let tools = match connection.handshake(&record.next_request_id) {
        Ok(tools) => tools,
        Err(error) => {
            record.kill_running_process();
            drop(connection);
            record.connected.store(false, Ordering::SeqCst);
            record.clear_tools();
            return Err(error.message());
        }
    };
    if record.removed.load(Ordering::SeqCst) || connection.is_dead() {
        record.kill_running_process();
        drop(connection);
        record.connected.store(false, Ordering::SeqCst);
        record.clear_tools();
        return Err("MCP server exited during initialization.".into());
    }

    *record
        .tools
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = tools;
    *slot = Some(connection);
    record.connected.store(true, Ordering::SeqCst);
    if record.removed.load(Ordering::SeqCst)
        || slot.as_ref().is_some_and(Connection::is_dead)
    {
        record.connected.store(false, Ordering::SeqCst);
        record.kill_running_process();
        let connection = slot.take();
        drop(connection);
        record.clear_tools();
        return Err("MCP server exited during initialization.".into());
    }
    Ok(record.summary())
}

fn validate_server_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.len() > MAX_NAME_BYTES || name.chars().any(char::is_control) {
        return Err("Server name must be nonempty, at most 128 bytes, and contain no control characters.".into());
    }
    Ok(name.to_owned())
}

fn validate_args(args: &[String]) -> Result<(), String> {
    if args.len() > MAX_ARGS {
        return Err("At most 32 executable arguments are allowed.".into());
    }
    if args
        .iter()
        .any(|argument| argument.len() > MAX_ARG_BYTES || argument.contains('\0'))
    {
        return Err("Each argument must be at most 4096 bytes and contain no NUL character.".into());
    }
    Ok(())
}

fn looks_like_url(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.contains("://")
        || lower.starts_with("http:")
        || lower.starts_with("https:")
        || lower.starts_with("file:")
}

fn validate_executable(executable: &str) -> Result<PathBuf, String> {
    if executable.is_empty() || executable.len() > 4096 || looks_like_url(executable) {
        return Err("Executable must be an absolute local file path, not a URL.".into());
    }
    let path = Path::new(executable);
    if !path.is_absolute() {
        return Err("Executable path must be absolute.".into());
    }
    // Reject UNC paths: this service only launches a locally selected executable.
    #[cfg(windows)]
    if executable.starts_with("\\\\") || executable.starts_with("//") {
        return Err("Network/UNC executable paths are not supported.".into());
    }
    #[cfg(not(windows))]
    if executable.starts_with("//") {
        return Err("Network executable paths are not supported.".into());
    }
    let metadata = fs::metadata(path)
        .map_err(|_| "Executable path must exist as a local file.".to_string())?;
    if !metadata.is_file() {
        return Err("Executable path must refer to a file.".into());
    }
    Ok(path.to_path_buf())
}

fn require_call_approval(approved: bool) -> Result<(), String> {
    if approved {
        Ok(())
    } else {
        Err("Explicit approval is required for every MCP tool call.".into())
    }
}

fn clear_shared_tools(tools: &RwLock<Vec<McpToolSummary>>) {
    tools
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
}

fn kill_and_wait(child: &Arc<Mutex<Child>>) {
    if let Ok(mut child) = child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

struct WriteJob {
    frame: Vec<u8>,
    done: Sender<Result<(), String>>,
}

enum ReaderEvent {
    Message(Value),
    Error(String),
    Closed,
}

struct Connection {
    child: Arc<Mutex<Child>>,
    writer: Sender<WriteJob>,
    events: Receiver<ReaderEvent>,
    dead: Arc<AtomicBool>,
}

impl Connection {
    fn spawn(
        executable: &Path,
        args: &[String],
        connected: Arc<AtomicBool>,
        tools: Arc<RwLock<Vec<McpToolSummary>>>,
    ) -> Result<Self, String> {
        let mut child = Command::new(executable)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| format!("Could not start the MCP executable: {error}"))?;

        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (stdin, stdout, stderr) = match (stdin, stdout, stderr) {
            (Some(stdin), Some(stdout), Some(stderr)) => (stdin, stdout, stderr),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Could not open MCP process pipes.".into());
            }
        };
        let child = Arc::new(Mutex::new(child));
        let dead = Arc::new(AtomicBool::new(false));
        let (writer, writer_rx) = mpsc::channel::<WriteJob>();
        let (events_tx, events) = mpsc::sync_channel::<ReaderEvent>(16);

        if let Err(error) = thread::Builder::new()
            .name("mcp-stdio-writer".into())
            .spawn(move || writer_loop(stdin, writer_rx))
        {
            kill_and_wait(&child);
            return Err(format!("Could not start MCP writer: {error}"));
        }

        let reader_dead = dead.clone();
        let reader_connected = connected.clone();
        let reader_tools = tools.clone();
        if let Err(error) = thread::Builder::new()
            .name("mcp-stdio-reader".into())
            .spawn(move || {
                reader_loop(
                    stdout,
                    events_tx,
                    reader_dead,
                    reader_connected,
                    reader_tools,
                )
            })
        {
            drop(writer);
            kill_and_wait(&child);
            return Err(format!("Could not start MCP reader: {error}"));
        }

        if let Err(error) = thread::Builder::new()
            .name("mcp-stderr-drain".into())
            .spawn(move || {
                let mut stderr = stderr;
                let mut sink = io::sink();
                let _ = io::copy(&mut stderr, &mut sink);
            })
        {
            drop(writer);
            kill_and_wait(&child);
            return Err(format!("Could not drain MCP stderr: {error}"));
        }

        Ok(Self {
            child,
            writer,
            events,
            dead,
        })
    }

    fn is_dead(&self) -> bool {
        self.dead.load(Ordering::SeqCst)
    }

    fn handshake(
        &mut self,
        next_request_id: &AtomicU64,
    ) -> Result<Vec<McpToolSummary>, RequestFailure> {
        let initialize_id = next_request_id
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |current| {
                current.checked_add(1)
            })
            .map_err(|_| RequestFailure::Transport("MCP request ID space is exhausted.".into()))?;
        let initialized = self.request_with_id(
            initialize_id,
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": { "name": "AgentOS", "version": "0.1.0" }
            }),
        )?;
        if initialized.get("protocolVersion").and_then(Value::as_str).is_none()
            || !initialized
                .get("capabilities")
                .is_some_and(Value::is_object)
        {
            return Err(RequestFailure::Transport(
                "MCP initialize response is missing protocol metadata.".into(),
            ));
        }
        self.send_notification("notifications/initialized", json!({}))
            .map_err(RequestFailure::Transport)?;

        let mut cursor: Option<String> = None;
        let mut seen_cursors = HashSet::new();
        let mut all_tools = Vec::new();
        let mut names = HashSet::new();
        let mut page_count = 0;
        loop {
            page_count += 1;
            if page_count > MAX_TOOL_PAGES {
                return Err(RequestFailure::Transport(
                    "MCP server exceeded the tool pagination limit.".into(),
                ));
            }
            let request_id = next_request_id
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |current| {
                    current.checked_add(1)
                })
                .map_err(|_| {
                    RequestFailure::Transport("MCP request ID space is exhausted.".into())
                })?;
            let params = cursor
                .as_ref()
                .map(|value| json!({ "cursor": value }))
                .unwrap_or_else(|| json!({}));
            let result = self.request_with_id(request_id, "tools/list", params)?;
            let (page, next_cursor) = parse_tool_page(result)
                .map_err(RequestFailure::Transport)?;
            for tool in page {
                if !names.insert(tool.name.clone()) {
                    return Err(RequestFailure::Transport(
                        "MCP server advertised a duplicate tool name.".into(),
                    ));
                }
                all_tools.push(tool);
                if all_tools.len() > MAX_TOOLS {
                    return Err(RequestFailure::Transport(
                        "MCP server advertised more than 100 tools.".into(),
                    ));
                }
            }
            match next_cursor {
                Some(next) => {
                    if !seen_cursors.insert(next.clone()) {
                        return Err(RequestFailure::Transport(
                            "MCP server repeated a pagination cursor.".into(),
                        ));
                    }
                    cursor = Some(next);
                }
                None => break,
            }
        }
        Ok(all_tools)
    }

    fn request(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
    ) -> Result<Value, RequestFailure> {
        self.request_with_id(id, method, params)
    }

    fn request_with_id(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
    ) -> Result<Value, RequestFailure> {
        let deadline = Instant::now() + REQUEST_TIMEOUT;
        let request = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });
        self.send_json(&request, deadline)
            .map_err(RequestFailure::Transport)?;
        self.wait_for_response(id, deadline)
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        let notification = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        });
        self.send_json(&notification, Instant::now() + REQUEST_TIMEOUT)
    }

    fn send_json(&self, value: &Value, deadline: Instant) -> Result<(), String> {
        let body = serde_json::to_vec(value).map_err(|_| "Could not encode MCP JSON-RPC message.")?;
        if body.len() > MAX_FRAME_BYTES {
            return Err("MCP JSON-RPC message exceeds the frame limit.".into());
        }
        let frame = make_frame(&body);
        let (done, result) = mpsc::channel();
        self.writer
            .send(WriteJob { frame, done })
            .map_err(|_| "MCP process stdin is closed.")?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("MCP request timed out after 30 seconds.".into());
        }
        result
            .recv_timeout(remaining)
            .map_err(|error| match error {
                RecvTimeoutError::Timeout => "MCP request timed out after 30 seconds.".to_owned(),
                RecvTimeoutError::Disconnected => "MCP process writer stopped.".to_owned(),
            })?
    }

    fn wait_for_response(&self, id: u64, deadline: Instant) -> Result<Value, RequestFailure> {
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(RequestFailure::Transport(
                    "MCP request timed out after 30 seconds.".into(),
                ));
            }
            let event = match self.events.recv_timeout(remaining) {
                Ok(event) => event,
                Err(RecvTimeoutError::Timeout) => {
                    return Err(RequestFailure::Transport(
                        "MCP request timed out after 30 seconds.".into(),
                    ));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(RequestFailure::Transport(
                        "MCP process reader stopped.".into(),
                    ));
                }
            };
            match event {
                ReaderEvent::Message(message) => {
                    if message.get("id").and_then(Value::as_u64) != Some(id) {
                        continue;
                    }
                    if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
                        return Err(RequestFailure::Transport(
                            "MCP server returned an invalid JSON-RPC response.".into(),
                        ));
                    }
                    if let Some(error) = message.get("error") {
                        let code = error.get("code").and_then(Value::as_i64);
                        let description = error
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("MCP server returned a JSON-RPC error.");
                        let description = truncate_utf8(description, 2048);
                        let message = match code {
                            Some(code) => format!("MCP server error {code}: {description}"),
                            None => format!("MCP server error: {description}"),
                        };
                        return Err(RequestFailure::Remote(message));
                    }
                    return message.get("result").cloned().ok_or_else(|| {
                        RequestFailure::Transport(
                            "MCP response did not contain a result.".into(),
                        )
                    });
                }
                ReaderEvent::Error(message) => {
                    return Err(RequestFailure::Transport(message));
                }
                ReaderEvent::Closed => {
                    return Err(RequestFailure::Transport(
                        "MCP process closed stdout.".into(),
                    ));
                }
            }
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        kill_and_wait(&self.child);
    }
}

enum RequestFailure {
    Remote(String),
    Transport(String),
}

impl RequestFailure {
    fn message(self) -> String {
        match self {
            Self::Remote(message) | Self::Transport(message) => message,
        }
    }
}

fn writer_loop(mut stdin: impl Write, jobs: Receiver<WriteJob>) {
    while let Ok(job) = jobs.recv() {
        let result = stdin
            .write_all(&job.frame)
            .and_then(|_| stdin.flush())
            .map_err(|error| format!("Could not write to MCP process: {error}"));
        let failed = result.is_err();
        let _ = job.done.send(result);
        if failed {
            return;
        }
    }
}

fn reader_loop(
    stdout: impl Read,
    events: SyncSender<ReaderEvent>,
    dead: Arc<AtomicBool>,
    connected: Arc<AtomicBool>,
    tools: Arc<RwLock<Vec<McpToolSummary>>>,
) {
    let mut reader = BufReader::new(stdout);
    loop {
        match read_frame(&mut reader) {
            Ok(Some(message)) => {
                if events.send(ReaderEvent::Message(message)).is_err() {
                    break;
                }
            }
            Ok(None) => {
                let _ = events.send(ReaderEvent::Closed);
                break;
            }
            Err(message) => {
                let _ = events.send(ReaderEvent::Error(message));
                break;
            }
        }
    }
    dead.store(true, Ordering::SeqCst);
    connected.store(false, Ordering::SeqCst);
    clear_shared_tools(&tools);
}

fn read_frame<R: BufRead>(reader: &mut R) -> Result<Option<Value>, String> {
    let Some(first_line) = read_header_line(reader)? else {
        return Ok(None);
    };
    let mut header_bytes = first_line.len();
    let mut content_length = None;
    let mut line = first_line;
    loop {
        let text = std::str::from_utf8(&line)
            .map_err(|_| "MCP frame header is not UTF-8.".to_string())?;
        let text = text.trim_end_matches(|character| character == '\r' || character == '\n');
        if text.trim().is_empty() {
            break;
        }
        let (key, value) = text
            .split_once(':')
            .ok_or_else(|| "MCP frame header is malformed.".to_string())?;
        if key.trim().eq_ignore_ascii_case("content-length") {
            if content_length.is_some() {
                return Err("MCP frame contains duplicate Content-Length headers.".into());
            }
            let parsed = value
                .trim()
                .parse::<usize>()
                .map_err(|_| "MCP Content-Length is invalid.".to_string())?;
            if parsed > MAX_FRAME_BYTES {
                return Err("MCP frame exceeds the size limit.".into());
            }
            content_length = Some(parsed);
        }
        let next_line = read_header_line(reader)?
            .ok_or_else(|| "MCP frame header ended unexpectedly.".to_string())?;
        header_bytes = header_bytes.saturating_add(next_line.len());
        if header_bytes > MAX_HEADER_BYTES {
            return Err("MCP frame headers exceed the size limit.".into());
        }
        line = next_line;
    }
    let content_length = content_length
        .ok_or_else(|| "MCP frame is missing Content-Length.".to_string())?;
    let mut body = vec![0_u8; content_length];
    reader
        .read_exact(&mut body)
        .map_err(|_| "MCP frame body ended unexpectedly.".to_string())?;
    let value = serde_json::from_slice(&body)
        .map_err(|_| "MCP frame body is not valid JSON.".to_string())?;
    Ok(Some(value))
}

fn read_header_line<R: BufRead>(reader: &mut R) -> Result<Option<Vec<u8>>, String> {
    let mut line = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .map_err(|_| "Could not read MCP frame headers.".to_string())?;
        if available.is_empty() {
            return if line.is_empty() {
                Ok(None)
            } else {
                Err("MCP frame header ended unexpectedly.".into())
            };
        }
        let newline = available.iter().position(|byte| *byte == b'\n');
        let count = newline.map_or(available.len(), |index| index + 1);
        if line.len().saturating_add(count) > MAX_HEADER_BYTES {
            return Err("MCP frame headers exceed the size limit.".into());
        }
        line.extend_from_slice(&available[..count]);
        reader.consume(count);
        if newline.is_some() {
            return Ok(Some(line));
        }
    }
}

fn make_frame(body: &[u8]) -> Vec<u8> {
    let mut frame = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    frame.extend_from_slice(body);
    frame
}

fn parse_tool_page(result: Value) -> Result<(Vec<McpToolSummary>, Option<String>), String> {
    let tools = result
        .get("tools")
        .and_then(Value::as_array)
        .ok_or("MCP tools/list response did not contain a tools array.")?;
    if tools.len() > MAX_TOOLS {
        return Err("MCP tools/list page contains more than 100 tools.".into());
    }
    let mut parsed = Vec::with_capacity(tools.len());
    for tool in tools {
        let name = tool
            .get("name")
            .and_then(Value::as_str)
            .ok_or("MCP server advertised a tool without a name.")?;
        let description = tool
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if name.is_empty()
            || name.len() > MAX_TOOL_NAME_BYTES
            || name.chars().any(char::is_control)
            || description.len() > MAX_TOOL_DESCRIPTION_BYTES
        {
            return Err("MCP server advertised invalid tool metadata.".into());
        }
        parsed.push(McpToolSummary {
            name: name.to_owned(),
            description: description.to_owned(),
        });
    }
    let next_cursor = match result.get("nextCursor") {
        None | Some(Value::Null) => None,
        Some(Value::String(cursor)) if !cursor.is_empty() && cursor.len() <= 4096 => {
            Some(cursor.clone())
        }
        Some(Value::String(_)) => return Err("MCP pagination cursor is invalid.".into()),
        Some(_) => return Err("MCP pagination cursor is invalid.".into()),
    };
    Ok((parsed, next_cursor))
}

fn truncate_utf8(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_owned();
    }
    let mut end = max_bytes;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn reads_content_length_frames_and_ignores_header_case() {
        let body = br#"{"jsonrpc":"2.0","id":7,"result":{}}"#;
        let mut bytes = format!("content-length: {}\r\nContent-Type: application/json\r\n\r\n", body.len())
            .into_bytes();
        bytes.extend_from_slice(body);
        let mut reader = Cursor::new(bytes);
        let frame = read_frame(&mut reader).expect("valid frame").expect("one frame");
        assert_eq!(frame["id"], 7);
        assert!(read_frame(&mut reader).expect("clean EOF").is_none());
    }

    #[test]
    fn rejects_missing_and_oversized_content_lengths() {
        let mut missing = Cursor::new(b"Content-Type: application/json\r\n\r\n{}".to_vec());
        assert!(read_frame(&mut missing).is_err());

        let oversized = format!("Content-Length: {}\r\n\r\n", MAX_FRAME_BYTES + 1);
        let mut reader = Cursor::new(oversized.into_bytes());
        assert!(read_frame(&mut reader).is_err());
    }

    #[test]
    fn validates_names_arguments_and_explicit_approval_without_side_effects() {
        assert!(validate_server_name("  local tools  ").is_ok());
        assert!(validate_server_name("\n").is_err());
        assert!(validate_args(&vec!["x".repeat(MAX_ARG_BYTES + 1)]).is_err());
        assert!(validate_args(&vec![String::new(); MAX_ARGS + 1]).is_err());
        assert!(require_call_approval(false).is_err());
        assert!(require_call_approval(true).is_ok());
        assert!(looks_like_url("https://example.invalid/server"));
        assert!(!looks_like_url("C:\\tools\\mcp.exe"));
    }

    #[test]
    fn bounds_advertised_tools_and_rejects_invalid_metadata() {
        let page = json!({
            "tools": [{ "name": "lookup", "description": "local lookup" }],
            "nextCursor": "page-2"
        });
        let (tools, cursor) = parse_tool_page(page).expect("valid page");
        assert_eq!(tools[0].name, "lookup");
        assert_eq!(cursor.as_deref(), Some("page-2"));

        let invalid = json!({ "tools": [{ "name": "", "description": "" }] });
        assert!(parse_tool_page(invalid).is_err());
        let too_many = json!({ "tools": vec![json!({ "name": "tool" }); MAX_TOOLS + 1] });
        assert!(parse_tool_page(too_many).is_err());
    }

    #[test]
    fn outgoing_frame_length_counts_utf8_json_bytes() {
        let body = r#"{"value":"café"}"#.as_bytes();
        let frame = make_frame(body);
        let header = format!("Content-Length: {}\r\n\r\n", body.len());
        assert!(frame.starts_with(header.as_bytes()));
        assert_eq!(&frame[header.len()..], body);
    }
}
