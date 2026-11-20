//! User-controlled local shells. These processes run with the user's privileges and
//! are not sandboxed. This module must not be called by repository or AI task data.
//! The streams are pipes, not a PTY: console-only features are not guaranteed.

use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Read, Write},
    process::{ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, SyncSender, TrySendError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const MAX_SESSIONS: usize = 8;
const MAX_INPUT_BYTES: usize = 64 * 1024;
const INPUT_QUEUE_DEPTH: usize = 8;
const MAX_OUTPUT_BYTES: usize = 512 * 1024;
const OUTPUT_TRUNCATED: &str = "[Earlier terminal output was discarded.]\n";

#[derive(Serialize)]
pub struct TerminalStarted {
    pub id: String,
}

#[derive(Serialize)]
pub struct TerminalRead {
    pub output: String,
    pub running: bool,
}

#[derive(Default)]
pub struct TerminalState {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    shutting_down: AtomicBool,
}

struct Session {
    input: Mutex<Option<SyncSender<Vec<u8>>>>,
    stop: Mutex<Option<mpsc::Sender<()>>>,
    output: Arc<Mutex<OutputBuffer>>,
    running: Arc<AtomicBool>,
}

#[derive(Default)]
struct OutputBuffer {
    text: String,
    truncated: bool,
}

impl OutputBuffer {
    fn push(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        if text.len() >= MAX_OUTPUT_BYTES {
            let mut start = text.len() - MAX_OUTPUT_BYTES;
            while !text.is_char_boundary(start) {
                start += 1;
            }
            self.text.clear();
            self.text.push_str(&text[start..]);
            self.truncated = true;
            return;
        }
        let excess = self.text.len().saturating_add(text.len()).saturating_sub(MAX_OUTPUT_BYTES);
        if excess != 0 {
            let mut end = excess;
            while !self.text.is_char_boundary(end) {
                end += 1;
            }
            self.text.drain(..end);
            self.truncated = true;
        }
        self.text.push_str(text);
    }

    fn take(&mut self) -> String {
        let text = std::mem::take(&mut self.text);
        if std::mem::take(&mut self.truncated) {
            format!("{OUTPUT_TRUNCATED}{text}")
        } else {
            text
        }
    }
}

impl Session {
    fn write(&self, input: String) -> Result<(), String> {
        if input.len() > MAX_INPUT_BYTES {
            return Err(format!("Terminal input exceeds the {MAX_INPUT_BYTES}-byte limit."));
        }
        if !self.running.load(Ordering::Acquire) {
            return Err("The terminal has exited.".into());
        }
        let sender = self.input.lock().map_err(|_| "Terminal input is unavailable.")?;
        let sender = sender.as_ref().ok_or("The terminal is stopping.")?;
        match sender.try_send(input.into_bytes()) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err("Terminal input is busy; try again shortly.".into()),
            Err(TrySendError::Disconnected(_)) => Err("The terminal no longer accepts input.".into()),
        }
    }

    fn read(&self) -> Result<TerminalRead, String> {
        // Holding the output lock when observing running ensures final buffered text
        // and the exit state are returned together after the readers finish.
        let mut output = self.output.lock().map_err(|_| "Terminal output is unavailable.")?;
        Ok(TerminalRead {
            output: output.take(),
            running: self.running.load(Ordering::Acquire),
        })
    }

    fn stop(&self) {
        // Never wait for the writer or child here: a command may have stopped
        // reading stdin, and the pipe writer may be blocked in the OS.
        if let Ok(mut sender) = self.input.lock() {
            sender.take();
        }
        if let Ok(mut sender) = self.stop.lock() {
            if let Some(sender) = sender.take() {
                let _ = sender.send(());
            }
        }
    }
}

impl TerminalState {
    fn session(&self, id: &str) -> Result<Arc<Session>, String> {
        let sessions = self.sessions.lock().map_err(|_| "Terminal state is unavailable.")?;
        sessions.get(id).cloned().ok_or_else(|| "Terminal session not found.".into())
    }

    /// Request shutdown of every terminal, without waiting on shell commands.
    /// Call when the application or its terminal-owning window closes.
    pub fn shutdown(&self) {
        let sessions = match self.sessions.lock() {
            Ok(mut sessions) => {
                self.shutting_down.store(true, Ordering::Release);
                std::mem::take(&mut *sessions)
            }
            Err(poisoned) => {
                self.shutting_down.store(true, Ordering::Release);
                std::mem::take(&mut *poisoned.into_inner())
            }
        };
        for session in sessions.into_values() {
            session.stop();
        }
    }
}

impl Drop for TerminalState {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Starts only a fixed local PowerShell or WSL shell, with no app credentials.
#[tauri::command]
pub fn terminal_start(shell: String, state: tauri::State<'_, TerminalState>) -> Result<TerminalStarted, String> {
    let mut sessions = state.sessions.lock().map_err(|_| "Terminal state is unavailable.")?;
    if state.shutting_down.load(Ordering::Acquire) {
        return Err("The terminal backend is shutting down.".into());
    }
    if sessions.len() >= MAX_SESSIONS {
        return Err(format!("At most {MAX_SESSIONS} terminal sessions may be open. Close an existing session first."));
    }
    let session = spawn_session(&shell)?;
    let id = uuid::Uuid::new_v4().to_string();
    sessions.insert(id.clone(), Arc::new(session));
    Ok(TerminalStarted { id })
}

/// Queues input verbatim; callers normally include a trailing newline.
#[tauri::command]
pub fn terminal_write(id: String, input: String, state: tauri::State<'_, TerminalState>) -> Result<(), String> {
    state.session(&id)?.write(input)
}

/// Returns and clears the output accumulated since the preceding read.
#[tauri::command]
pub fn terminal_read(id: String, state: tauri::State<'_, TerminalState>) -> Result<TerminalRead, String> {
    state.session(&id)?.read()
}

#[tauri::command]
pub fn terminal_stop(id: String, state: tauri::State<'_, TerminalState>) -> Result<(), String> {
    let session = state.sessions.lock().map_err(|_| "Terminal state is unavailable.")?
        .remove(&id).ok_or("Terminal session not found.")?;
    session.stop();
    Ok(())
}

fn write_loop(mut stdin: ChildStdin, receiver: mpsc::Receiver<Vec<u8>>) {
    for bytes in receiver {
        if stdin.write_all(&bytes).is_err() || stdin.flush().is_err() {
            break;
        }
    }
}

// Decode stdout and stderr independently, preserving UTF-8 sequences split by
// pipe reads. Invalid bytes are replaced; console programs using a legacy code
// page may not display faithfully.
fn read_loop<R: Read>(mut reader: R, output: Arc<Mutex<OutputBuffer>>, finished: Arc<AtomicUsize>) {
    let mut pending = Vec::with_capacity(8196);
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                pending.extend_from_slice(&buf[..n]);
                decode_pending(&mut pending, false, &output);
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    decode_pending(&mut pending, true, &output);
    finished.fetch_add(1, Ordering::Release);
}

fn decode_pending(pending: &mut Vec<u8>, eof: bool, output: &Mutex<OutputBuffer>) {
    let mut consumed = 0;
    let mut decoded = String::new();
    while consumed < pending.len() {
        match std::str::from_utf8(&pending[consumed..]) {
            Ok(s) => {
                decoded.push_str(s);
                consumed = pending.len();
            }
            Err(error) => {
                let valid_end = consumed + error.valid_up_to();
                // from_utf8 has already validated this prefix.
                if let Ok(prefix) = std::str::from_utf8(&pending[consumed..valid_end]) {
                    decoded.push_str(prefix);
                }
                consumed = valid_end;
                match error.error_len() {
                    Some(n) => {
                        decoded.push('\u{fffd}');
                        consumed += n;
                    }
                    None if eof => {
                        decoded.push('\u{fffd}');
                        consumed = pending.len();
                    }
                    None => break,
                }
            }
        }
    }
    pending.drain(..consumed);
    if !decoded.is_empty() {
        if let Ok(mut output) = output.lock() {
            output.push(&decoded);
        }
    }
}

#[cfg(windows)]
fn spawn_session(shell: &str) -> Result<Session, String> {
    use std::os::windows::process::CommandExt;

    let mut program = windows_job::system_directory()?;
    let mut command = match shell {
        "powershell" => {
            program.push("WindowsPowerShell");
            program.push("v1.0");
            program.push("powershell.exe");
            let mut command = Command::new(program);
            command.args([
                "-NoLogo", "-NoProfile", "-NoExit", "-Command",
                "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
            ]);
            command
        }
        "wsl" => {
            program.push("wsl.exe");
            let mut command = Command::new(program);
            // A fixed interactive POSIX shell in the user's default distribution.
            command.args(["--exec", "/bin/sh", "-i"]);
            command
        }
        _ => return Err("Shell must be 'powershell' or 'wsl'.".into()),
    };

    // The shell is user-controlled, but application/API credentials must not be
    // injected into its environment. Inherit only ordinary OS/session settings.
    // Shells still have the user's normal access to files and credential stores.
    // WSL also initializes its own Linux environment, independent of this list.
    command.env_clear();
    for key in [
        "SystemRoot", "WINDIR", "ComSpec", "PATH", "PATHEXT", "TEMP", "TMP",
        "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
        "PROGRAMDATA", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles",
        "CommonProgramFiles(x86)", "USERNAME", "USERDOMAIN", "COMPUTERNAME",
        "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "PUBLIC",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| format!("Could not start {shell}: {e}"))?;
    let job = match windows_job::Job::attach(&child) {
        Ok(job) => job,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
    };
    let stdin = child.stdin.take().ok_or("Could not open terminal input.")?;
    let stdout = child.stdout.take().ok_or("Could not open terminal output.")?;
    let stderr = child.stderr.take().ok_or("Could not open terminal error output.")?;
    let output = Arc::new(Mutex::new(OutputBuffer::default()));
    let finished = Arc::new(AtomicUsize::new(0));
    let running = Arc::new(AtomicBool::new(true));
    let (input_tx, input_rx) = mpsc::sync_channel(INPUT_QUEUE_DEPTH);
    let (stop_tx, stop_rx) = mpsc::channel();

    let out = Arc::clone(&output);
    let done = Arc::clone(&finished);
    thread::Builder::new().name("terminal-stdout".into()).spawn(move || read_loop(stdout, out, done))
        .map_err(|e| format!("Could not start terminal output reader: {e}"))?;
    let out = Arc::clone(&output);
    let done = Arc::clone(&finished);
    thread::Builder::new().name("terminal-stderr".into()).spawn(move || read_loop(stderr, out, done))
        .map_err(|e| format!("Could not start terminal error reader: {e}"))?;
    thread::Builder::new().name("terminal-stdin".into()).spawn(move || write_loop(stdin, input_rx))
        .map_err(|e| format!("Could not start terminal input writer: {e}"))?;

    let alive = Arc::clone(&running);
    let final_output = Arc::clone(&output);
    thread::Builder::new().name("terminal-supervisor".into()).spawn(move || {
        // Only this thread owns the child and job. Dropping the job kills its
        // Windows process tree, including programs blocked on redirected pipes.
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {}
                Err(_) => {
                    let _ = child.kill();
                    break;
                }
            }
            match stop_rx.recv_timeout(Duration::from_millis(50)) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let _ = child.kill();
                    break;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
        drop(job);
        // Reap off the IPC thread even if the OS takes a long time to exit.
        let _ = child.wait();
        let deadline = Instant::now() + Duration::from_secs(1);
        while finished.load(Ordering::Acquire) < 2 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        // Keep the flag update ordered with the readers' final output writes.
        let _guard = final_output.lock().ok();
        alive.store(false, Ordering::Release);
    }).map_err(|e| format!("Could not start terminal supervisor: {e}"))?;

    Ok(Session { input: Mutex::new(Some(input_tx)), stop: Mutex::new(Some(stop_tx)), output, running })
}

#[cfg(not(windows))]
fn spawn_session(_shell: &str) -> Result<Session, String> {
    Err("The terminal backend is available on Windows only.".into())
}

#[cfg(windows)]
mod windows_job {
    use std::{ffi::c_void, os::windows::io::AsRawHandle, path::PathBuf, process::Child, ptr};

    type Handle = *mut c_void;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;

    #[repr(C)]
    struct BasicLimits {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }
    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }
    #[repr(C)]
    struct ExtendedLimits {
        basic: BasicLimits,
        io: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(attributes: *const c_void, name: *const u16) -> Handle;
        fn SetInformationJobObject(job: Handle, class: i32, info: *const c_void, len: u32) -> i32;
        fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
    }

    pub fn system_directory() -> Result<PathBuf, String> {
        use std::os::windows::ffi::OsStringExt;
        let mut buf = vec![0u16; 32768];
        let len = unsafe { GetSystemDirectoryW(buf.as_mut_ptr(), buf.len() as u32) } as usize;
        if len == 0 || len >= buf.len() {
            return Err(format!("Could not locate the Windows system directory: {}", std::io::Error::last_os_error()));
        }
        buf.truncate(len);
        Ok(PathBuf::from(std::ffi::OsString::from_wide(&buf)))
    }

    pub struct Job(Handle);
    // Windows kernel handles may be transferred between threads; this handle is
    // owned and closed exactly once by its supervisor.
    unsafe impl Send for Job {}

    impl Job {
        pub fn attach(child: &Child) -> Result<Self, String> {
            let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if raw.is_null() {
                return Err(format!("Could not create terminal process group: {}", std::io::Error::last_os_error()));
            }
            let job = Self(raw);
            let mut limits: ExtendedLimits = unsafe { std::mem::zeroed() };
            limits.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if unsafe {
                SetInformationJobObject(raw, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    &limits as *const _ as *const c_void, std::mem::size_of::<ExtendedLimits>() as u32)
            } == 0 {
                return Err(format!("Could not configure terminal process cleanup: {}", std::io::Error::last_os_error()));
            }
            if unsafe { AssignProcessToJobObject(raw, child.as_raw_handle() as Handle) } == 0 {
                return Err(format!("Could not attach terminal process cleanup: {}", std::io::Error::last_os_error()));
            }
            Ok(job)
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0); }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buffer_is_bounded_and_preserves_utf8() {
        let mut buffer = OutputBuffer::default();
        buffer.push(&"a".repeat(MAX_OUTPUT_BYTES - 1));
        buffer.push("é!");
        assert!(buffer.text.len() <= MAX_OUTPUT_BYTES);
        assert!(buffer.text.ends_with("é!"));
        let result = buffer.take();
        assert!(result.starts_with(OUTPUT_TRUNCATED));
        assert!(buffer.take().is_empty());
    }

    #[test]
    fn decoder_handles_split_and_invalid_utf8() {
        let output = Mutex::new(OutputBuffer::default());
        let mut pending = vec![b'a', 0xe2, 0x82];
        decode_pending(&mut pending, false, &output);
        assert_eq!(output.lock().unwrap().take(), "a");
        pending.extend_from_slice(&[0xac, 0xff, b'b']);
        decode_pending(&mut pending, false, &output);
        assert_eq!(output.lock().unwrap().take(), "€�b");
        assert!(pending.is_empty());
        pending.push(0xe2);
        decode_pending(&mut pending, true, &output);
        assert_eq!(output.lock().unwrap().take(), "�");
    }

    #[test]
    fn input_is_bounded_and_queue_does_not_block() {
        let (tx, rx) = mpsc::sync_channel(INPUT_QUEUE_DEPTH);
        let (stop_tx, _stop_rx) = mpsc::channel();
        let session = Session {
            input: Mutex::new(Some(tx)),
            stop: Mutex::new(Some(stop_tx)),
            output: Arc::new(Mutex::new(OutputBuffer::default())),
            running: Arc::new(AtomicBool::new(true)),
        };
        assert!(session.write("x".repeat(MAX_INPUT_BYTES + 1)).is_err());
        for _ in 0..INPUT_QUEUE_DEPTH { session.write("x\n".into()).unwrap(); }
        assert!(session.write("y\n".into()).unwrap_err().contains("busy"));
        assert_eq!(rx.recv().unwrap(), b"x\n");
        session.stop();
        assert!(session.write("z\n".into()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn stop_returns_promptly_during_a_hung_command() {
        let session = spawn_session("powershell").unwrap();
        session.write("Start-Sleep -Seconds 60\n".into()).unwrap();
        thread::sleep(Duration::from_millis(500));
        let start = Instant::now();
        session.stop();
        assert!(start.elapsed() < Duration::from_secs(2));
        let deadline = Instant::now() + Duration::from_secs(10);
        while session.read().unwrap().running {
            assert!(Instant::now() < deadline, "PowerShell did not stop in time");
            thread::sleep(Duration::from_millis(25));
        }
    }

    // Run explicitly on machines with a configured default WSL distribution.
    #[cfg(windows)]
    #[test]
    #[ignore = "requires an installed default WSL distribution"]
    fn wsl_accepts_input_and_exits() {
        let session = spawn_session("wsl").unwrap();
        session.write("printf 'wsl-terminal-test-marker\\n'\nexit\n".into()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut text = String::new();
        loop {
            let part = session.read().unwrap();
            text.push_str(&part.output);
            if !part.running { break; }
            assert!(Instant::now() < deadline, "WSL did not exit in time");
            thread::sleep(Duration::from_millis(25));
        }
        assert!(text.contains("wsl-terminal-test-marker"), "WSL did not run the command: {text}");
        session.stop();
    }

    #[cfg(windows)]
    #[test]
    fn powershell_accepts_incremental_input_and_exits() {
        let session = spawn_session("powershell").unwrap();
        session.write("Write-Output ('first-' + 'marker')\n".into()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut text = String::new();
        while !text.contains("first-marker") {
            let part = session.read().unwrap();
            assert!(part.running, "PowerShell exited before receiving a second command");
            text.push_str(&part.output);
            assert!(Instant::now() < deadline, "PowerShell did not process the first command");
            thread::sleep(Duration::from_millis(25));
        }
        session.write("Write-Output ('second-' + 'marker'); [Console]::Error.WriteLine('error-marker')\nexit\n".into()).unwrap();
        loop {
            let part = session.read().unwrap();
            text.push_str(&part.output);
            if !part.running { break; }
            assert!(Instant::now() < deadline, "PowerShell did not exit in time");
            thread::sleep(Duration::from_millis(25));
        }
        assert!(text.contains("second-marker"));
        assert!(text.contains("error-marker"));
        assert!(session.read().unwrap().output.is_empty());
        session.stop();
    }
}
