//! Native Windows WSL package-manager backend.
//!
//! These commands call the user's real `wsl.exe` and run as the selected
//! distribution's current user. Package changes modify that real distribution;
//! they are not sandboxed. The frontend must require explicit user confirmation
//! before invoking `wsl_package_action`. Do not invoke package mutations from AI
//! or automated task flows.

use serde::Serialize;
use std::{
    collections::HashSet,
    env,
    io::Read,
    process::{Child, Command, ExitStatus, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

const MAX_DISTRIBUTIONS: usize = 50;
const MAX_PACKAGES: usize = 2_000;
const MAX_QUERY_OUTPUT: usize = 2 * 1024 * 1024;
const MAX_ACTION_OUTPUT: usize = 256 * 1024;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
const ACTION_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const MANAGER_PROBE: &str = "if command -v apt-get >/dev/null 2>&1; then printf 'apt\\n'; elif command -v dnf >/dev/null 2>&1; then printf 'dnf\\n'; elif command -v pacman >/dev/null 2>&1; then printf 'pacman\\n'; elif command -v zypper >/dev/null 2>&1; then printf 'zypper\\n'; else printf 'none\\n'; fi";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Distribution {
    pub name: String,
    pub default: bool,
    pub manager: Option<String>,
    pub package_count: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    pub success: bool,
    pub output: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Manager {
    Apt,
    Dnf,
    Pacman,
    Zypper,
}

impl Manager {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "apt" => Some(Self::Apt),
            "dnf" => Some(Self::Dnf),
            "pacman" => Some(Self::Pacman),
            "zypper" => Some(Self::Zypper),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Apt => "apt",
            Self::Dnf => "dnf",
            Self::Pacman => "pacman",
            Self::Zypper => "zypper",
        }
    }
}

struct CapturedOutput {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    captured: usize,
    truncated: bool,
}

impl CapturedOutput {
    fn new() -> Self {
        Self {
            stdout: Vec::new(),
            stderr: Vec::new(),
            captured: 0,
            truncated: false,
        }
    }
}

struct ProcessResult {
    status: ExitStatus,
    timed_out: bool,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    truncated: bool,
}

impl ProcessResult {
    fn stdout_text(&self) -> String {
        decode_wsl_output(&self.stdout)
    }

    fn display_output(&self, limit: usize) -> String {
        let mut text = self.stdout_text();
        let stderr = decode_wsl_output(&self.stderr);
        if !stderr.is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str("[stderr]\n");
            text.push_str(&stderr);
        }

        let needs_truncation_marker = self.truncated || text.len() > limit;
        let mut suffix = String::new();
        if self.timed_out {
            suffix.push_str("\n[command timed out]");
        }
        if needs_truncation_marker {
            suffix.push_str("\n[output truncated]");
        }

        let text_limit = limit.saturating_sub(suffix.len());
        truncate_utf8(&mut text, text_limit);
        text.push_str(&suffix);
        text
    }
}

/// Lists installed distributions and probes each one for the highest-priority
/// supported package manager. Package counts reflect at most the first 2,000
/// parsed inventory entries per distribution.
#[tauri::command(rename_all = "camelCase")]
pub async fn wsl_distributions() -> Result<Vec<Distribution>, String> {
    tauri::async_runtime::spawn_blocking(distributions_impl)
        .await
        .map_err(|_| "Could not enumerate WSL distributions.".to_string())?
}

/// Reads a package inventory without changing the selected distribution.
#[tauri::command(rename_all = "camelCase")]
pub async fn wsl_packages(distro: String, manager: String) -> Result<Vec<Package>, String> {
    tauri::async_runtime::spawn_blocking(move || packages_impl(&distro, &manager))
        .await
        .map_err(|_| "Could not read the WSL package inventory.".to_string())?
}

/// Performs an explicitly user-confirmed package mutation in the real WSL distro.
#[tauri::command(rename_all = "camelCase")]
pub async fn wsl_package_action(
    distro: String,
    manager: String,
    action: String,
    package: String,
) -> Result<ActionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        package_action_impl(&distro, &manager, &action, &package)
    })
    .await
    .map_err(|_| "Could not run the WSL package operation.".to_string())?
}

fn distributions_impl() -> Result<Vec<Distribution>, String> {
    let names = list_distribution_names()?;
    if names.is_empty() {
        return Ok(Vec::new());
    }

    let default = list_default_distribution(&names).ok().flatten();
    let mut distributions = Vec::with_capacity(names.len());
    for name in names {
        let manager = detect_manager(&name).ok().flatten();
        let package_count = manager.as_ref().and_then(|manager| {
            read_inventory(&name, Manager::parse(manager)?)
                .ok()
                .map(|packages| packages.len())
        });
        distributions.push(Distribution {
            default: default.as_deref() == Some(name.as_str()),
            name,
            manager,
            package_count,
        });
    }
    Ok(distributions)
}

fn packages_impl(distro: &str, manager_name: &str) -> Result<Vec<Package>, String> {
    let manager = Manager::parse(manager_name)
        .ok_or_else(|| "Unsupported package manager. Use apt, dnf, pacman, or zypper.".to_string())?;
    validate_selected_distribution(distro)?;
    ensure_detected_manager(distro, manager)?;
    read_inventory(distro, manager)
}

fn package_action_impl(
    distro: &str,
    manager_name: &str,
    action: &str,
    package: &str,
) -> Result<ActionResult, String> {
    let manager = Manager::parse(manager_name)
        .ok_or_else(|| "Unsupported package manager. Use apt, dnf, pacman, or zypper.".to_string())?;
    let action = match action {
        "install" => Action::Install,
        "remove" => Action::Remove,
        "update" => Action::Update,
        _ => return Err("Unsupported package action. Use install, remove, or update.".into()),
    };
    match action {
        Action::Update if !package.is_empty() => {
            return Err("The package value must be empty for an update action.".into());
        }
        Action::Install | Action::Remove if !valid_package_name(package) => {
            return Err("Invalid package name.".into());
        }
        _ => {}
    }

    validate_selected_distribution(distro)?;
    ensure_detected_manager(distro, manager)?;

    let mut args = vec![
        "--distribution".to_string(),
        distro.to_string(),
        "--exec".to_string(),
    ];
    args.extend(action_command(manager, action, package));
    let result = run_wsl(&args, ACTION_TIMEOUT, MAX_ACTION_OUTPUT)?;
    let success = !result.timed_out && result.status.success();
    let mut output = result.display_output(MAX_ACTION_OUTPUT);
    if !success {
        if !output.is_empty() {
            output.push_str("\n\n");
        }
        output.push_str(
            "Package operations run as the distribution's current user; no sudo was used. If elevated access is needed, run the package manager in your own WSL session.",
        );
        truncate_utf8(&mut output, MAX_ACTION_OUTPUT);
    }
    Ok(ActionResult { success, output })
}

#[derive(Clone, Copy)]
enum Action {
    Install,
    Remove,
    Update,
}

fn action_command(manager: Manager, action: Action, package: &str) -> Vec<String> {
    let words: Vec<&str> = match (manager, action) {
        (Manager::Apt, Action::Install) => vec![
            "env",
            "DEBIAN_FRONTEND=noninteractive",
            "apt-get",
            "install",
            "-y",
        ],
        (Manager::Apt, Action::Remove) => vec![
            "env",
            "DEBIAN_FRONTEND=noninteractive",
            "apt-get",
            "remove",
            "-y",
        ],
        (Manager::Apt, Action::Update) => vec![
            "env",
            "DEBIAN_FRONTEND=noninteractive",
            "apt-get",
            "update",
            "-y",
        ],
        (Manager::Dnf, Action::Install) => vec!["dnf", "-y", "install", "--"],
        (Manager::Dnf, Action::Remove) => vec!["dnf", "-y", "remove", "--"],
        (Manager::Dnf, Action::Update) => vec!["dnf", "-y", "upgrade"],
        (Manager::Pacman, Action::Install) => {
            vec!["pacman", "--noconfirm", "-S", "--needed"]
        }
        (Manager::Pacman, Action::Remove) => vec!["pacman", "--noconfirm", "-R"],
        (Manager::Pacman, Action::Update) => vec!["pacman", "--noconfirm", "-Syu"],
        (Manager::Zypper, Action::Install) => {
            vec!["zypper", "--non-interactive", "install"]
        }
        (Manager::Zypper, Action::Remove) => {
            vec!["zypper", "--non-interactive", "remove"]
        }
        (Manager::Zypper, Action::Update) => vec!["zypper", "--non-interactive", "update"],
    };
    let mut args = words.into_iter().map(str::to_string).collect::<Vec<_>>();
    if !matches!(action, Action::Update) {
        args.push(package.to_string());
    }
    args
}

fn list_distribution_names() -> Result<Vec<String>, String> {
    let result = run_wsl(
        &["--list".into(), "--quiet".into()],
        COMMAND_TIMEOUT,
        MAX_QUERY_OUTPUT,
    )?;
    if result.timed_out || !result.status.success() {
        return Err(command_failure("Could not list WSL distributions", &result));
    }
    Ok(parse_distribution_names(&result.stdout_text()))
}

fn list_default_distribution(known_names: &[String]) -> Result<Option<String>, String> {
    let result = run_wsl(
        &["--list".into(), "--verbose".into()],
        COMMAND_TIMEOUT,
        MAX_QUERY_OUTPUT,
    )?;
    if result.timed_out || !result.status.success() {
        return Err(command_failure("Could not identify the default WSL distribution", &result));
    }
    Ok(parse_default_distribution(&result.stdout_text(), known_names))
}

fn validate_selected_distribution(distro: &str) -> Result<(), String> {
    validate_distribution_name(distro)?;
    let names = list_distribution_names()?;
    if names.iter().any(|name| name == distro) {
        Ok(())
    } else {
        Err("The selected WSL distribution is not currently registered.".into())
    }
}

fn ensure_detected_manager(distro: &str, requested: Manager) -> Result<(), String> {
    match detect_manager(distro)? {
        Some(found) if found == requested.as_str() => Ok(()),
        _ => Err("The selected package manager is not the detected manager for this WSL distribution.".into()),
    }
}

fn detect_manager(distro: &str) -> Result<Option<String>, String> {
    let args = vec![
        "--distribution".to_string(),
        distro.to_string(),
        "--exec".to_string(),
        "sh".to_string(),
        "-lc".to_string(),
        MANAGER_PROBE.to_string(),
    ];
    let result = run_wsl(&args, COMMAND_TIMEOUT, 64 * 1024)?;
    if result.timed_out || !result.status.success() {
        return Err(command_failure("Could not detect the WSL package manager", &result));
    }
    Ok(parse_manager_output(&result.stdout_text()).map(|manager| manager.as_str().to_string()))
}

fn read_inventory(distro: &str, manager: Manager) -> Result<Vec<Package>, String> {
    let mut args = vec![
        "--distribution".to_string(),
        distro.to_string(),
        "--exec".to_string(),
    ];
    args.extend(inventory_command(manager));
    let result = run_wsl(&args, COMMAND_TIMEOUT, MAX_QUERY_OUTPUT)?;
    if result.timed_out || !result.status.success() {
        return Err(command_failure("Could not read the WSL package inventory", &result));
    }
    Ok(parse_inventory(manager, &result.stdout_text()))
}

fn inventory_command(manager: Manager) -> Vec<String> {
    match manager {
        Manager::Apt => vec![
            "dpkg-query".into(),
            "-W".into(),
            "-f=${binary:Package}\\t${Version}\\n".into(),
        ],
        Manager::Dnf => vec![
            "rpm".into(),
            "-qa".into(),
            "--qf".into(),
            "%{NAME}\\t%{VERSION}-%{RELEASE}\\n".into(),
        ],
        Manager::Pacman => vec!["pacman".into(), "-Q".into()],
        // --details adds the Name and Version columns consumed by the parser.
        Manager::Zypper => vec![
            "zypper".into(),
            "--no-remote".into(),
            "search".into(),
            "-i".into(),
            "--details".into(),
        ],
    }
}

fn parse_inventory(manager: Manager, output: &str) -> Vec<Package> {
    let mut packages = Vec::new();
    let mut zypper_columns: Option<(usize, usize)> = None;

    for line in output.lines() {
        if packages.len() >= MAX_PACKAGES {
            break;
        }
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let parsed = match manager {
            Manager::Apt | Manager::Dnf => line
                .split_once('\t')
                .map(|(name, version)| (name.trim(), version.trim())),
            Manager::Pacman => {
                let mut fields = line.split_whitespace();
                fields.next().zip(fields.next())
            }
            Manager::Zypper => parse_zypper_row(line, &mut zypper_columns),
        };
        if let Some((name, version)) = parsed {
            if !name.is_empty() && !version.is_empty() {
                packages.push(Package {
                    name: name.to_string(),
                    version: version.to_string(),
                });
            }
        }
    }
    packages
}

fn parse_zypper_row<'a>(
    line: &'a str,
    columns: &mut Option<(usize, usize)>,
) -> Option<(&'a str, &'a str)> {
    let cells = line
        .trim_matches('|')
        .split('|')
        .map(str::trim)
        .collect::<Vec<_>>();
    if cells.len() < 3 {
        return None;
    }

    if cells.iter().any(|cell| cell.eq_ignore_ascii_case("name")) {
        let name = cells.iter().position(|cell| cell.eq_ignore_ascii_case("name"))?;
        let version = cells
            .iter()
            .position(|cell| cell.eq_ignore_ascii_case("version"))?;
        *columns = Some((name, version));
        return None;
    }

    let (name_column, version_column) = (*columns)?;
    if !cells.first()?.trim().to_ascii_lowercase().starts_with('i') {
        return None;
    }
    Some((cells.get(name_column)?.trim(), cells.get(version_column)?.trim()))
}

fn parse_distribution_names(output: &str) -> Vec<String> {
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    for line in output.lines() {
        let mut candidate = line.trim().trim_start_matches('\u{feff}').trim();
        if let Some(without_default_marker) = candidate.strip_prefix('*') {
            candidate = without_default_marker.trim();
        }
        if candidate.is_empty()
            || !validate_distribution_name(candidate).is_ok()
            || !seen.insert(candidate.to_string())
        {
            continue;
        }
        names.push(candidate.to_string());
        if names.len() == MAX_DISTRIBUTIONS {
            break;
        }
    }
    names
}

fn parse_default_distribution(output: &str, known_names: &[String]) -> Option<String> {
    let mut candidates = known_names.iter().collect::<Vec<_>>();
    candidates.sort_by_key(|name| std::cmp::Reverse(name.len()));
    for line in output.lines() {
        let trimmed = line.trim_start().trim_start_matches('\u{feff}').trim_start();
        let Some(rest) = trimmed.strip_prefix('*') else {
            continue;
        };
        let rest = rest.trim_start();
        for name in &candidates {
            if rest == name.as_str()
                || rest
                    .strip_prefix(name.as_str())
                    .is_some_and(|suffix| suffix.chars().next().is_some_and(char::is_whitespace))
            {
                return Some((**name).clone());
            }
        }
    }
    None
}

fn parse_manager_output(output: &str) -> Option<Manager> {
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .and_then(Manager::parse)
}

fn validate_distribution_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 128
        || name.starts_with('-')
        || name.trim() != name
        || name.chars().any(char::is_control)
    {
        return Err("Invalid WSL distribution name.".into());
    }
    Ok(())
}

fn valid_package_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 128 || !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes[1..].iter().all(|byte| {
        byte.is_ascii_alphanumeric() || matches!(*byte, b'+' | b'_' | b'.' | b':' | b'@' | b'-')
    })
}

fn command_failure(context: &str, result: &ProcessResult) -> String {
    let mut message = format!("{context} (exit code {}).", result.status.code().map_or_else(
        || "unknown".to_string(),
        |code| code.to_string()
    ));
    let output = result.display_output(MAX_QUERY_OUTPUT);
    if !output.is_empty() {
        message.push(' ');
        message.push_str(&output);
    }
    message
}

fn run_wsl(arguments: &[String], timeout: Duration, max_output: usize) -> Result<ProcessResult, String> {
    let mut command = wsl_command()?;
    command
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start wsl.exe. Confirm that WSL is installed and available.".to_string())?;

    let stdout = child.stdout.take().ok_or_else(|| {
        terminate_child(&mut child);
        "Could not capture WSL command output.".to_string()
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        terminate_child(&mut child);
        "Could not capture WSL command errors.".to_string()
    })?;
    let capture = Arc::new(Mutex::new(CapturedOutput::new()));
    let stdout_reader = {
        let capture = Arc::clone(&capture);
        let max_output = max_output;
        thread::Builder::new()
            .name("wsl-stdout-reader".into())
            .spawn(move || drain_pipe(stdout, capture, max_output, true))
            .map_err(|_| {
                terminate_child(&mut child);
                "Could not start the WSL output reader.".to_string()
            })?
    };
    let stderr_reader = {
        let capture = Arc::clone(&capture);
        let max_output = max_output;
        match thread::Builder::new()
            .name("wsl-stderr-reader".into())
            .spawn(move || drain_pipe(stderr, capture, max_output, false))
        {
            Ok(reader) => reader,
            Err(_) => {
                terminate_child(&mut child);
                let _ = stdout_reader.join();
                return Err("Could not start the WSL error reader.".into());
            }
        }
    };

    let deadline = Instant::now() + timeout;
    let (status, timed_out) = loop {
        match child.try_wait() {
            Ok(Some(status)) => break (status, false),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let status = child
                    .wait()
                    .map_err(|_| "Could not stop a timed-out WSL command.".to_string())?;
                break (status, true);
            }
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(_) => {
                terminate_child(&mut child);
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err("Could not monitor the WSL command.".into());
            }
        }
    };

    let _ = stdout_reader.join();
    let _ = stderr_reader.join();
    let captured = capture
        .lock()
        .map_err(|_| "WSL command output is unavailable.".to_string())?;
    Ok(ProcessResult {
        status,
        timed_out,
        stdout: captured.stdout.clone(),
        stderr: captured.stderr.clone(),
        truncated: captured.truncated,
    })
}

fn terminate_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn drain_pipe<R: Read>(
    mut reader: R,
    capture: Arc<Mutex<CapturedOutput>>,
    max_output: usize,
    is_stdout: bool,
) {
    let mut buffer = [0u8; 8192];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                let Ok(mut captured) = capture.lock() else {
                    break;
                };
                let remaining = max_output.saturating_sub(captured.captured);
                let kept = read.min(remaining);
                if kept != 0 {
                    if is_stdout {
                        captured.stdout.extend_from_slice(&buffer[..kept]);
                    } else {
                        captured.stderr.extend_from_slice(&buffer[..kept]);
                    }
                    captured.captured += kept;
                }
                if kept < read {
                    captured.truncated = true;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

#[cfg(windows)]
fn wsl_command() -> Result<Command, String> {
    let system_root = env::var_os("SystemRoot")
        .ok_or_else(|| "Could not locate the Windows system directory.".to_string())?;
    let executable = std::path::PathBuf::from(&system_root)
        .join("System32")
        .join("wsl.exe");
    let mut command = Command::new(executable);
    // Do not pass app credentials or arbitrary environment variables to WSL.
    // Keep only Windows identity/profile/runtime values needed by wsl.exe.
    command.env_clear().env("SystemRoot", &system_root).env("WINDIR", &system_root);
    for key in [
        "TEMP",
        "TMP",
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "USERNAME",
        "USERDOMAIN",
        "HOMEDRIVE",
        "HOMEPATH",
    ] {
        if let Some(value) = env::var_os(key) {
            command.env(key, value);
        }
    }
    Ok(command)
}

#[cfg(not(windows))]
fn wsl_command() -> Result<Command, String> {
    Err("The WSL package backend is available only on Windows.".into())
}

fn decode_wsl_output(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }

    let (body, endian) = if bytes.starts_with(&[0xff, 0xfe]) {
        (&bytes[2..], Some(false))
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        (&bytes[2..], Some(true))
    } else {
        let pairs = bytes.len() / 2;
        let even_nuls = bytes.chunks_exact(2).filter(|pair| pair[0] == 0).count();
        let odd_nuls = bytes.chunks_exact(2).filter(|pair| pair[1] == 0).count();
        let likely_utf16 = pairs >= 2 && odd_nuls > even_nuls && odd_nuls * 3 >= pairs;
        (bytes, likely_utf16.then_some(false))
    };

    let decoded = if let Some(big_endian) = endian {
        let units = body
            .chunks_exact(2)
            .map(|pair| {
                if big_endian {
                    u16::from_be_bytes([pair[0], pair[1]])
                } else {
                    u16::from_le_bytes([pair[0], pair[1]])
                }
            })
            .collect::<Vec<_>>();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(body).into_owned()
    };
    decoded
        .chars()
        .filter(|character| *character != '\0' && *character != '\r' && *character != '\u{feff}')
        .collect()
}

fn truncate_utf8(text: &mut String, max_bytes: usize) {
    if text.len() <= max_bytes {
        return;
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf16le_and_strips_nuls_and_carriage_returns() {
        let mut bytes = vec![0xff, 0xfe];
        for unit in "* Ubuntu\r\n".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(decode_wsl_output(&bytes), "* Ubuntu\n");
    }

    #[test]
    fn decodes_utf16le_without_a_bom() {
        let bytes = "Ubuntu\n".encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>();
        assert_eq!(decode_wsl_output(&bytes), "Ubuntu\n");
    }

    #[test]
    fn parses_quiet_distribution_list_and_caps_results() {
        let mut listing = String::from("\u{feff}Ubuntu\r\n* Debian\r\n-invalid\r\n");
        for index in 0..60 {
            listing.push_str(&format!("Distro{index}\n"));
        }
        let names = parse_distribution_names(&listing);
        assert_eq!(names[0], "Ubuntu");
        assert_eq!(names[1], "Debian");
        assert!(!names.iter().any(|name| name == "-invalid"));
        assert_eq!(names.len(), MAX_DISTRIBUTIONS);
    }

    #[test]
    fn detects_default_distribution_from_verbose_table() {
        let names = vec!["Ubuntu".to_string(), "Debian Testing".to_string()];
        let verbose = "  NAME                 STATE           VERSION\n* Debian Testing       Running         2\n  Ubuntu               Stopped         2\n";
        assert_eq!(parse_default_distribution(verbose, &names), Some("Debian Testing".into()));
        assert_eq!(parse_default_distribution("NAME STATE VERSION\nUbuntu Running 2", &names), None);
    }

    #[test]
    fn validates_package_and_distribution_arguments() {
        for allowed in ["bash", "libfoo:amd64", "name+extra", "x.y_1@repo-2"] {
            assert!(valid_package_name(allowed), "{allowed}");
        }
        for rejected in ["", "-help", "two words", "a/b", "a;id", "x\\ny", "é"] {
            assert!(!valid_package_name(rejected), "{rejected}");
        }
        assert!(validate_distribution_name("Ubuntu 24.04").is_ok());
        for rejected in ["", "-Ubuntu", " Ubuntu", "Ubuntu\nOther", &"x".repeat(129)] {
            assert!(validate_distribution_name(rejected).is_err(), "{rejected:?}");
        }
    }

    #[test]
    fn accepts_only_supported_manager_identifiers_and_probe_output() {
        assert_eq!(Manager::parse("apt"), Some(Manager::Apt));
        assert_eq!(Manager::parse("dnf"), Some(Manager::Dnf));
        assert_eq!(Manager::parse("pacman"), Some(Manager::Pacman));
        assert_eq!(Manager::parse("zypper"), Some(Manager::Zypper));
        assert_eq!(Manager::parse("apt-get"), None);
        assert_eq!(parse_manager_output("shell startup\napt\n"), Some(Manager::Apt));
        assert_eq!(parse_manager_output("none\n"), None);
    }

    #[test]
    fn parses_manager_inventory_formats_and_caps_rows() {
        assert_eq!(
            parse_inventory(Manager::Apt, "bash\t5.2\nlibfoo:amd64\t1.0\nmalformed\n"),
            vec![
                Package { name: "bash".into(), version: "5.2".into() },
                Package { name: "libfoo:amd64".into(), version: "1.0".into() },
            ]
        );
        assert_eq!(
            parse_inventory(Manager::Dnf, "bash\t5.2-1\n"),
            vec![Package { name: "bash".into(), version: "5.2-1".into() }]
        );
        assert_eq!(
            parse_inventory(Manager::Pacman, "bash 5.2-1\ninvalid\n"),
            vec![Package { name: "bash".into(), version: "5.2-1".into() }]
        );
        let zypper = "S | Name | Type | Version | Arch | Repository\n--+------+------+-+\ni | bash | package | 5.2-1 | x86_64 | @System\n";
        assert_eq!(
            parse_inventory(Manager::Zypper, zypper),
            vec![Package { name: "bash".into(), version: "5.2-1".into() }]
        );
        let many = (0..MAX_PACKAGES + 1)
            .map(|index| format!("pkg{index}\t1\n"))
            .collect::<String>();
        assert_eq!(parse_inventory(Manager::Apt, &many).len(), MAX_PACKAGES);
    }

    #[test]
    fn update_requires_no_package_and_mutations_use_fixed_argv() {
        assert!(matches!(
            package_action_impl("Ubuntu", "apt", "update", "x"),
            Err(message) if message.contains("empty")
        ));
        assert_eq!(
            action_command(Manager::Apt, Action::Install, "bash"),
            vec!["env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "bash"]
        );
        assert_eq!(
            action_command(Manager::Pacman, Action::Update, ""),
            vec!["pacman", "--noconfirm", "-Syu"]
        );
    }
}
