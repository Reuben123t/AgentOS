use crate::types::{Change, InputFile, ModelProposal, Prepared};
use similar::TextDiff;
use std::{collections::{HashMap, HashSet}, fs::{self, File, OpenOptions}, io::{Read, Write}, path::{Component, Path, PathBuf}, process::{Command, Stdio}, thread, time::{Duration, Instant}};
use uuid::Uuid;

pub const MAX_FILE: usize = 256 * 1024;
pub const MAX_TOTAL: usize = 1024 * 1024;
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;

#[cfg(test)]
thread_local! {
    // Tests pin Git to an absolute executable discovered from PATH before a
    // fixture changes CWD. This bypass is test-only; production always applies
    // trusted_git_path's repository/worktree/temp exclusions.
    static TEST_GIT_EXECUTABLE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn test_git_executable() -> Result<PathBuf, String> {
    TEST_GIT_EXECUTABLE.with(|cell| cell.borrow().clone()).ok_or_else(|| "Test Git executable was not pinned.".into())
}

#[cfg(test)]
fn pin_test_git_executable() -> Result<PathBuf, String> {
    let path = std::env::var_os("PATH").ok_or("Git is not on PATH.")?;
    for entry in std::env::split_paths(&path) {
        if !entry.is_absolute() || entry.components().any(|c| matches!(c, Component::CurDir | Component::ParentDir)) { continue; }
        let executable = fs::canonicalize(entry.join(if cfg!(windows) { "git.exe" } else { "git" })).ok();
        if let Some(executable) = executable.filter(|p| metadata_safe(p).map(|m| m.is_file()).unwrap_or(false)) {
            TEST_GIT_EXECUTABLE.with(|cell| *cell.borrow_mut() = Some(executable.clone()));
            return Ok(executable);
        }
    }
    Err("Tests require Git in an absolute PATH directory.".into())
}

fn git_executable(blocked: &[&Path]) -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Ok(executable) = test_git_executable() { return Ok(executable); }
    trusted_git_path(blocked)
}

// A worktree is not an OS sandbox. No project code is executed here. Git uses a
// private, freshly initialized metadata directory rather than repository config,
// hooks, aliases, or its index. Worktrees are deliberately sparse: only selected
// files are materialized, avoiding checkout filters and repository hooks.
// Windows directory handles held without FILE_SHARE_DELETE prevent ordinary
// rename/delete and junction substitution while sensitive operations run. This
// is defense in depth, not a sandbox or protection from a privileged same-user
// process able to alter objects, the filesystem, or private Git metadata.
#[cfg(windows)]
struct PathGuards(Vec<File>);

#[cfg(windows)]
impl PathGuards {
    fn new() -> Self { Self(Vec::new()) }

    fn hold(&mut self, path: &Path, directory: bool) -> Result<(), String> {
        self.hold_impl(path, directory, !directory)
    }

    fn hold_executable(&mut self, path: &Path) -> Result<(), String> {
        self.hold_impl(path, false, false)
    }

    fn hold_impl(&mut self, path: &Path, directory: bool, reject_hardlinks: bool) -> Result<(), String> {
        use std::os::windows::{ffi::OsStrExt, io::{AsRawHandle, FromRawHandle}};
        use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Storage::FileSystem::{
            CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        };
        let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        wide.push(0);
        let handle = unsafe { CreateFileW(
            wide.as_ptr(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(), OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | if directory { FILE_FLAG_BACKUP_SEMANTICS } else { 0 },
            std::ptr::null_mut(),
        ) };
        if handle == INVALID_HANDLE_VALUE { return Err("Could not safely lock a path against replacement.".into()); }
        let handle = unsafe { File::from_raw_handle(handle as _) };
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        let info_ok = unsafe { GetFileInformationByHandle(handle.as_raw_handle() as _, &mut info) } != 0;
        if !info_ok && directory {
            let err = unsafe { GetLastError() };
            return Err(format!("Could not inspect opened directory {} (Windows error {err}).", path.display()));
        }
        if info_ok {
            if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory {
                return Err("Symbolic links, reparse points, and non-regular paths are not allowed.".into());
            }
            if reject_hardlinks && info.nNumberOfLinks != 1 {
                return Err("Hardlinked files are not supported.".into());
            }
        } else if reject_hardlinks {
            // Fail closed on unknown file-link metadata for data files.
            return Err("Could not validate hardlink count on a file.".into());
        }
        self.0.push(handle);
        Ok(())
    }

    fn hold_ancestors(&mut self, path: &Path) -> Result<(), String> {
        let mut built = PathBuf::new();
        let mut rooted = false;
        for component in path.components() {
            match component {
                Component::Prefix(_) => built.push(component.as_os_str()),
                Component::RootDir => { built.push(component.as_os_str()); rooted = true; }
                Component::Normal(_) if rooted => built.push(component.as_os_str()),
                Component::Normal(_) => return Err("Unsafe path component.".into()),
                _ => return Err("Unsafe path component.".into()),
            }
            if rooted { self.hold(&built, true)?; }
        }
        Ok(())
    }

    fn hold_parent(&mut self, root: &Path, relative: &str) -> Result<(), String> {
        validate_path(relative)?;
        let mut path = root.to_path_buf();
        let parts: Vec<_> = relative.split('/').collect();
        for part in &parts[..parts.len() - 1] {
            path.push(part);
            self.hold(&path, true)?;
        }
        Ok(())
    }
}

#[cfg(not(windows))]
struct PathGuards;
#[cfg(not(windows))]
impl PathGuards {
    fn new() -> Self { Self }
    fn hold(&mut self, _: &Path, _: bool) -> Result<(), String> { Err("This backend requires Windows path protections.".into()) }
    fn hold_ancestors(&mut self, _: &Path) -> Result<(), String> { Err("This backend requires Windows path protections.".into()) }
    fn hold_parent(&mut self, _: &Path, _: &str) -> Result<(), String> { Err("This backend requires Windows path protections.".into()) }
}

struct Git {
    home: PathBuf,
    git_dir: Option<PathBuf>,
    work_tree: Option<PathBuf>,
    objects: Option<PathBuf>,
}

fn trusted_git_path(blocked: &[&Path]) -> Result<PathBuf, String> {
    let path = std::env::var_os("PATH").ok_or("Git is not on PATH.")?;
    let temp = fs::canonicalize(std::env::temp_dir()).map_err(|_| "Could not resolve temporary directory.")?;
    for entry in std::env::split_paths(&path) {
        if !entry.is_absolute() || entry.components().any(|c| matches!(c, Component::CurDir | Component::ParentDir)) { continue; }
        let Ok(dir) = fs::canonicalize(&entry) else { continue };
        let inside = |base: &Path| {
            let lower_dir = dir.to_string_lossy().to_lowercase();
            let lower_base = base.to_string_lossy().to_lowercase();
            lower_dir == lower_base || lower_dir.starts_with(&(lower_base.trim_end_matches(['/', '\\']).to_string() + "\\"))
                || lower_dir.starts_with(&(lower_base.trim_end_matches(['/', '\\']).to_string() + "/"))
        };
        if inside(&temp) || blocked.iter().any(|base| fs::canonicalize(base).map(|p| inside(&p)).unwrap_or(true)) { continue; }
        if safe_ancestors(&dir).is_err() { continue; }
        let executable = dir.join(if cfg!(windows) { "git.exe" } else { "git" });
        if metadata_safe(&executable).map(|m| m.is_file()).unwrap_or(false) { return Ok(executable); }
    }
    Err("No trusted absolute Git executable was found outside the repository and temporary directories.".into())
}

impl Git {
    fn run(&self, args: &[&str], input: Option<&[u8]>, success_required: bool) -> Result<(i32, Vec<u8>), String> {
        let tag = Uuid::new_v4().to_string();
        let output_path = self.home.join(format!("out-{tag}"));
        let error_path = self.home.join(format!("err-{tag}"));
        let input_path = self.home.join(format!("in-{tag}"));
        let result = (|| {
            let out = OpenOptions::new().write(true).create_new(true).open(&output_path).map_err(|_| "Could not create Git output file.")?;
            let err = OpenOptions::new().write(true).create_new(true).open(&error_path).map_err(|_| "Could not create Git error file.")?;
            let stdin = if let Some(data) = input {
                let mut f = OpenOptions::new().write(true).create_new(true).open(&input_path).map_err(|_| "Could not create Git input file.")?;
                f.write_all(data).map_err(|_| "Could not write Git input.")?;
                drop(f);
                Stdio::from(File::open(&input_path).map_err(|_| "Could not open Git input.")?)
            } else { Stdio::null() };
            let mut blocked = vec![self.home.as_path()];
            if let Some(tree) = &self.work_tree { blocked.push(tree); }
            if let Some(objects) = &self.objects {
                if let Some(root) = objects.parent().and_then(Path::parent) { blocked.push(root); }
            }
            let executable = git_executable(&blocked)?;
            let mut executable_guards = PathGuards::new();
            executable_guards.hold_ancestors(executable.parent().ok_or("Invalid Git executable path.")?)?;
            executable_guards.hold_executable(&executable)?;
            let mut cmd = Command::new(executable);
            cmd.current_dir(self.work_tree.as_ref().unwrap_or(&self.home)).env_clear();
            for key in ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "COMSPEC"] {
                if let Some(value) = std::env::var_os(key) { cmd.env(key, value); }
            }
            cmd.env("HOME", &self.home).env("XDG_CONFIG_HOME", self.home.join("empty-template"))
                .env("GIT_ATTR_NOSYSTEM", "1")
                .env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
                .env("GIT_CONFIG_SYSTEM", if cfg!(windows) { "NUL" } else { "/dev/null" })
                .env("GIT_TERMINAL_PROMPT", "0").env("GIT_NO_REPLACE_OBJECTS", "1")
                .env("GIT_OPTIONAL_LOCKS", "0").env("GIT_LFS_SKIP_SMUDGE", "1")
                .env("GIT_TEMPLATE_DIR", self.home.join("empty-template"));
            if let Some(objects) = &self.objects { cmd.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", objects); }
            if let Some(dir) = &self.git_dir { cmd.arg("--git-dir").arg(dir); }
            if let Some(dir) = &self.work_tree { cmd.arg("--work-tree").arg(dir); }
            for setting in ["core.fsmonitor=false", "core.autocrlf=false", "core.safecrlf=false", "core.filemode=true", "core.symlinks=false", "core.protectNTFS=true", "diff.external=", "core.quotePath=false"] {
                cmd.arg("-c").arg(setting);
            }
            cmd.arg("-c").arg(format!("core.hooksPath={}", self.home.join("empty-hooks").display()));
            cmd.arg("-c").arg(format!("core.attributesFile={}", if cfg!(windows) { "NUL" } else { "/dev/null" }));
            cmd.arg("-c").arg(format!("core.excludesFile={}", self.home.join("global-ignore").display()));
            cmd.args(args).stdin(stdin).stdout(Stdio::from(out)).stderr(Stdio::from(err));
            #[cfg(windows)]
            { use std::os::windows::process::CommandExt; cmd.creation_flags(0x08000000); }
            let mut child = cmd.spawn().map_err(|_| "Could not start Git. Install Git for Windows and ensure it is on PATH.")?;
            let started = Instant::now();
            let status = loop {
                if let Some(status) = child.try_wait().map_err(|_| "Could not wait for Git.")? { break status; }
                if started.elapsed() > Duration::from_secs(30) || fs::metadata(&output_path).map(|m| m.len() > MAX_OUTPUT).unwrap_or(false) {
                    let _ = child.kill(); let _ = child.wait();
                    return Err("Git timed out or produced too much output.".into());
                }
                thread::sleep(Duration::from_millis(25));
            };
            let metadata = fs::metadata(&output_path).map_err(|_| "Could not read Git output.")?;
            if metadata.len() > MAX_OUTPUT { return Err("Git produced too much output.".into()); }
            let bytes = fs::read(&output_path).map_err(|_| "Could not read Git output.")?;
            let err_meta = fs::metadata(&error_path).map_err(|_| "Could not inspect Git error output.")?;
            if err_meta.len() > 64 * 1024 { return Err("Git produced too much diagnostic output.".into()); }
            let diagnostics = fs::read(&error_path).map_err(|_| "Could not read Git diagnostics.")?;
            let code = status.code().unwrap_or(-1);
            if success_required && code != 0 {
                let message = String::from_utf8_lossy(&diagnostics);
                return Err(format!("Git operation failed: {}", message.chars().take(1000).collect::<String>()));
            }
            Ok((code, bytes))
        })();
        let _ = fs::remove_file(output_path); let _ = fs::remove_file(error_path); let _ = fs::remove_file(input_path);
        result
    }
}

fn metadata_safe(path: &Path) -> Result<fs::Metadata, String> {
    let m = fs::symlink_metadata(path).map_err(|_| format!("A required path is missing or inaccessible: {}", path.display()))?;
    if m.file_type().is_symlink() { return Err("Symbolic links and reparse points are not allowed.".into()); }
    #[cfg(windows)]
    { use std::os::windows::fs::MetadataExt; if m.file_attributes() & 0x400 != 0 { return Err("Symbolic links and reparse points are not allowed.".into()); } }
    Ok(m)
}

fn safe_ancestors(path: &Path) -> Result<(), String> {
    if !path.is_absolute() { return Err("Repository path must be absolute.".into()); }
    let mut built = PathBuf::new();
    let mut rooted = false;
    for part in path.components() {
        match part {
            Component::Prefix(_) => built.push(part.as_os_str()),
            Component::RootDir => { built.push(part.as_os_str()); rooted = true; }
            Component::Normal(_) if rooted => built.push(part.as_os_str()),
            Component::Normal(_) => return Err("Repository path must not contain traversal components.".into()),
            _ => return Err("Repository path must not contain traversal components.".into()),
        }
        if rooted { metadata_safe(&built)?; }
    }
    Ok(())
}

fn read_bounded(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let m = metadata_safe(path)?;
    if !m.is_file() || m.len() > limit as u64 { return Err("A required file is not a regular file or exceeds the size limit.".into()); }
    let mut f = File::open(path).map_err(|_| "Could not open a required file.")?;
    let mut out = Vec::new();
    Read::by_ref(&mut f).take(limit as u64 + 1).read_to_end(&mut out).map_err(|_| "Could not read a required file.")?;
    if out.len() > limit { return Err("A required file exceeds the size limit.".into()); }
    Ok(out)
}

pub fn validate_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.len() > 1024 || path.starts_with('/') || path.contains('\\') { return Err("File paths must be relative forward-slash paths.".into()); }
    for part in path.split('/') {
        let lower = part.to_ascii_lowercase();
        let stem = lower.split('.').next().unwrap_or("");
        if part.is_empty() || part == "." || part == ".." || part.ends_with(['.', ' '])
            || part.bytes().any(|b| b < 32 || b == 127 || b"<>:\"|?*".contains(&b))
            || lower == ".git" || lower.starts_with(".git~")
            || matches!(stem, "con" | "prn" | "aux" | "nul" | "clock$" | "com1" | "com2" | "com3" | "com4" | "com5" | "com6" | "com7" | "com8" | "com9" | "lpt1" | "lpt2" | "lpt3" | "lpt4" | "lpt5" | "lpt6" | "lpt7" | "lpt8" | "lpt9") {
            return Err("File path contains an unsafe Windows path component.".into());
        }
        if lower == ".env" || lower.starts_with(".env.") || lower == ".ssh" || lower == ".aws" || lower == ".gnupg"
            || lower == "credentials" || lower == "secrets" || lower == "secret" || lower == "id_rsa" || lower == "id_ed25519"
            || lower.ends_with(".pem") || lower.ends_with(".p12") || lower.ends_with(".pfx") || lower.ends_with(".key") {
            return Err("Secret-like files and directories cannot be uploaded or changed.".into());
        }
    }
    Ok(())
}

fn check_file(root: &Path, path: &str) -> Result<PathBuf, String> {
    validate_path(path)?;
    let mut p = root.to_path_buf();
    let parts: Vec<_> = path.split('/').collect();
    for (i, part) in parts.iter().enumerate() {
        p.push(part);
        let m = metadata_safe(&p)?;
        if i + 1 < parts.len() && !m.is_dir() { return Err("File parent is not a directory.".into()); }
        if i + 1 == parts.len() && !m.is_file() { return Err("Selected path is not a regular file.".into()); }
    }
    Ok(p)
}

fn valid_oid(s: &str) -> bool { s.len() == 40 && s.bytes().all(|c| c.is_ascii_hexdigit()) }

fn head(git_dir: &Path) -> Result<String, String> {
    let head = String::from_utf8(read_bounded(&git_dir.join("HEAD"), 4096)?).map_err(|_| "Invalid repository HEAD.")?;
    let value = head.trim();
    if valid_oid(value) { return Ok(value.to_ascii_lowercase()); }
    let name = value.strip_prefix("ref: ").ok_or("Invalid repository HEAD.")?;
    if !name.starts_with("refs/") || name.len() > 512 || name.split('/').any(|p| p.is_empty() || p == "." || p == ".." || !p.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))) {
        return Err("Unsupported repository HEAD reference.".into());
    }
    let mut ref_path = git_dir.to_path_buf();
    for part in name.split('/') {
        ref_path.push(part);
        if ref_path.exists() { metadata_safe(&ref_path)?; }
    }
    let result = if ref_path.exists() {
        String::from_utf8(read_bounded(&ref_path, 4096)?).map_err(|_| "Invalid repository reference.")?.trim().to_string()
    } else {
        let text = String::from_utf8(read_bounded(&git_dir.join("packed-refs"), 4 * 1024 * 1024)?).map_err(|_| "Invalid packed references.")?;
        text.lines().filter_map(|l| l.split_once(' ')).find_map(|(id, r)| (r == name).then_some(id.to_string())).ok_or("Repository has no committed HEAD.")?
    };
    if !valid_oid(&result) { return Err("Only SHA-1 repositories with a committed HEAD are supported.".into()); }
    Ok(result.to_ascii_lowercase())
}

fn git(prep: &Prepared, dir: PathBuf, tree: Option<PathBuf>) -> Git {
    Git { home: prep.git_dir.parent().unwrap().to_path_buf(), git_dir: Some(dir), work_tree: tree, objects: Some(prep.root.join(".git").join("objects")) }
}

fn reject_gitlinks(git: &Git, base: &str) -> Result<(), String> {
    let (_, tree) = git.run(&["ls-tree", "-r", "-z", base], None, true)?;
    if tree.split(|b| *b == 0).any(|entry| entry.starts_with(b"160000 ")) {
        return Err("Repositories containing submodules are not supported for safe task execution.".into());
    }
    Ok(())
}

fn linked_dir(prep: &Prepared) -> Result<PathBuf, String> {
    let text = String::from_utf8(read_bounded(&prep.worktree.join(".git"), 4096)?).map_err(|_| "Invalid private worktree metadata.")?;
    let p = PathBuf::from(text.trim().strip_prefix("gitdir: ").ok_or("Invalid private worktree metadata.")?);
    if !p.starts_with(prep.git_dir.join("worktrees")) { return Err("Invalid private worktree metadata.".into()); }
    metadata_safe(&p)?;
    Ok(p)
}

fn make_parent(root: &Path, rel: &str) -> Result<PathBuf, String> {
    validate_path(rel)?;
    let mut p = root.to_path_buf();
    let parts: Vec<_> = rel.split('/').collect();
    for part in &parts[..parts.len()-1] {
        p.push(part);
        if !p.exists() { fs::create_dir(&p).map_err(|_| "Could not create private worktree directory.")?; }
        if !metadata_safe(&p)?.is_dir() { return Err("Unsafe private worktree directory.".into()); }
    }
    p.push(parts[parts.len()-1]);
    Ok(p)
}

fn add_ignore_file(target: &mut Vec<u8>, path: &Path) -> Result<(), String> {
    if path.exists() {
        target.extend_from_slice(&read_bounded(path, 256 * 1024)?);
        target.push(b'\n');
    }
    Ok(())
}

pub fn prepare(repo: &str, selected: &[String], id: &str) -> Result<Prepared, String> {
    let root = PathBuf::from(repo);
    safe_ancestors(&root)?;
    if !metadata_safe(&root)?.is_dir() { return Err("Repository path is not a directory.".into()); }
    let mut repo_guards = PathGuards::new();
    repo_guards.hold_ancestors(&root)?;
    let root = fs::canonicalize(root).map_err(|_| "Could not resolve repository path.")?;
    let original_git = root.join(".git");
    if !metadata_safe(&original_git)?.is_dir() { return Err("Only standard repositories with a .git directory are supported; linked worktrees and submodules are not supported.".into()); }
    repo_guards.hold(&original_git, true)?;
    let objects = original_git.join("objects");
    if !metadata_safe(&objects)?.is_dir() { return Err("Repository object store is not a regular directory.".into()); }
    repo_guards.hold(&objects, true)?;
    let base = head(&original_git)?;
        let temp = std::env::temp_dir().join(format!("agentos-task-{id}"));
    fs::create_dir(&temp).map_err(|_| "Could not create private task directory.")?;
    let result = (|| {
        for dir in ["empty-hooks", "empty-template"] { fs::create_dir(temp.join(dir)).map_err(|_| "Could not initialize private Git directory.")?; }
        let mut ignores = Vec::new();
        // Standard global ignores and per-repository excludes are consulted without
        // loading any untrusted Git config. Secret-like names are additionally denied.
        add_ignore_file(&mut ignores, &original_git.join("info").join("exclude"))?;
        if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
            add_ignore_file(&mut ignores, &PathBuf::from(&home).join(".gitignore"))?;
            add_ignore_file(&mut ignores, &PathBuf::from(&home).join(".config").join("git").join("ignore"))?;
        }
        fs::write(temp.join("global-ignore"), ignores).map_err(|_| "Could not prepare ignore rules.")?;
        let private_git = temp.join("private.git");
        let init = Git { home: temp.clone(), git_dir: None, work_tree: None, objects: None };
        init.run(&["init", "--bare", "--quiet", private_git.to_str().ok_or("Invalid task directory.")?], None, true)?;
        let mut prep = Prepared { root: root.clone(), git_dir: private_git.clone(), worktree: temp.join("worktree"), base: base.clone(), inputs: Vec::new() };
        let root_git = git(&prep, private_git.clone(), Some(root.clone()));
        reject_gitlinks(&root_git, &base)?;
        let mut seen = HashSet::new();
        let mut total = 0usize;
        for path in selected {
            validate_path(path)?;
            if !seen.insert(path.to_lowercase()) { return Err("Duplicate selected file path.".into()); }
            repo_guards.hold_parent(&root, path)?;
            let full = check_file(&root, path)?;
            repo_guards.hold(&full, false)?;
            let bytes = read_bounded(&full, MAX_FILE)?;
            total = total.saturating_add(bytes.len());
            if total > MAX_TOTAL { return Err("Selected files exceed the combined size limit.".into()); }
            let content = String::from_utf8(bytes.clone()).map_err(|_| "Selected files must be UTF-8.")?;
            if content.contains('\0') { return Err("Binary files are not supported.".into()); }
            let (ignore, _) = root_git.run(&["check-ignore", "--no-index", "-q", "--", path], None, false)?;
            if ignore == 0 { return Err("An ignored file cannot be uploaded.".into()); }
            if ignore != 1 { return Err(format!("Could not safely evaluate Git ignore rules (Git exit {ignore}).")); }
            let (_, tree) = root_git.run(&["ls-tree", "-z", &base, "--", path], None, true)?;
            let tree = std::str::from_utf8(&tree).map_err(|_| "Invalid Git tree entry.")?;
            let entry = tree.strip_suffix('\0').ok_or("Selected file must be tracked in the base commit.")?;
            let (meta, name) = entry.split_once('\t').ok_or("Invalid Git tree entry.")?;
            let mut fields = meta.split(' ');
            let mode = fields.next().ok_or("Invalid Git tree entry.")?;
            let kind = fields.next().ok_or("Invalid Git tree entry.")?;
            let oid = fields.next().ok_or("Invalid Git tree entry.")?;
            if name != path || kind != "blob" || !matches!(mode, "100644" | "100755") || !valid_oid(oid) || fields.next().is_some() { return Err("Selected file must be a tracked regular file.".into()); }
            let (_, size) = root_git.run(&["cat-file", "-s", oid], None, true)?;
            let size = std::str::from_utf8(&size).ok().and_then(|s| s.trim().parse::<usize>().ok()).ok_or("Invalid blob size.")?;
            if size > MAX_FILE { return Err("Base file exceeds the size limit.".into()); }
            let (_, original) = root_git.run(&["cat-file", "blob", oid], None, true)?;
            if original != bytes { return Err("Selected files must match the committed HEAD before starting.".into()); }
            prep.inputs.push(InputFile { path: path.clone(), content, mode: mode.to_string() });
        }
        if head(&original_git)? != base { return Err("Repository HEAD changed while preparing the task.".into()); }
        let base_git = git(&prep, private_git.clone(), None);
        base_git.run(&["worktree", "add", "--detach", "--no-checkout", "--quiet", prep.worktree.to_str().ok_or("Invalid worktree path.")?, &base], None, true)?;
        let linked = linked_dir(&prep)?;
        let wt_git = git(&prep, linked, Some(prep.worktree.clone()));
        wt_git.run(&["read-tree", &base], None, true)?;
        for file in &prep.inputs {
            let dest = make_parent(&prep.worktree, &file.path)?;
            let mut f = OpenOptions::new().create_new(true).write(true).open(dest).map_err(|_| "Could not populate private worktree.")?;
            f.write_all(file.content.as_bytes()).map_err(|_| "Could not populate private worktree.")?;
        }
        Ok(prep)
    })();
    if result.is_err() { let _ = fs::remove_dir_all(temp); }
    result
}

pub fn proposal(prep: &Prepared, p: ModelProposal) -> Result<(String, Vec<Change>, String), String> {
    if p.summary.len() > 16 * 1024 || p.files.len() > prep.inputs.len() { return Err("Proposal exceeds the size limit.".into()); }
    let inputs: HashMap<_, _> = prep.inputs.iter().map(|f| (f.path.as_str(), f)).collect();
    let mut seen = HashSet::new();
    let mut changes = Vec::new();
    let mut preview = String::new();
    let mut total = 0usize;
    for file in p.files {
        validate_path(&file.path)?;
        if !seen.insert(file.path.to_lowercase()) { return Err("Proposal has duplicate paths.".into()); }
        let old = inputs.get(file.path.as_str()).ok_or("Proposal refers to a file that was not selected.")?;
        let content = match (file.action.as_str(), file.content) {
            ("replace", Some(value)) if value.len() <= MAX_FILE && !value.contains('\0') => Some(value),
            ("delete", None) => None,
            _ => return Err("Proposal contains an invalid action or file content.".into()),
        };
        total = total.saturating_add(content.as_ref().map_or(0, String::len));
        if total > MAX_TOTAL { return Err("Proposal exceeds the combined size limit.".into()); }
        if content.as_deref() == Some(old.content.as_str()) { continue; }
        let after = content.as_deref().unwrap_or("");
        let old_header = format!("a/{}", file.path);
        let new_header = if content.is_none() { "/dev/null".to_string() } else { format!("b/{}", file.path) };
        preview.push_str(&format!("diff --git a/{0} b/{0}\n", file.path));
        if content.is_none() { preview.push_str(&format!("deleted file mode {}\n", old.mode)); }
        let hunks = TextDiff::from_lines(old.content.as_str(), after).unified_diff().context_radius(3).header(&old_header, &new_header).to_string();
        if hunks.is_empty() && content.is_none() {
            preview.push_str(&format!("--- {old_header}\n+++ /dev/null\n"));
        } else {
            preview.push_str(&hunks);
        }
        changes.push(Change { path: file.path, mode: old.mode.clone(), content });
    }
    if preview.len() > MAX_OUTPUT as usize { return Err("Proposal diff exceeds the size limit.".into()); }
    Ok((p.summary, changes, preview))
}

fn verify_index(prep: &Prepared, changes: &[Change]) -> Result<(), String> {
    let wt_git = git(prep, linked_dir(prep)?, Some(prep.worktree.clone()));
    let (_, raw) = wt_git.run(&["diff", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff", "--no-textconv", &prep.base, "--"], None, true)?;
    let fields: Vec<_> = raw.split(|b| *b == 0).filter(|f| !f.is_empty()).collect();
    if fields.len() != changes.len() * 2 { return Err("Worktree index contains unapproved changes.".into()); }
    let expected: HashMap<_, _> = changes.iter().map(|c| (c.path.as_str(), c)).collect();
    let mut seen = HashSet::new();
    for pair in fields.chunks_exact(2) {
        let name = std::str::from_utf8(pair[1]).map_err(|_| "Invalid staged path.")?;
        if !seen.insert(name) { return Err("Duplicate staged path.".into()); }
        let change = expected.get(name).ok_or("Worktree index contains an unapproved path.")?;
        let header = std::str::from_utf8(pair[0]).map_err(|_| "Invalid staged entry.")?;
        let parts: Vec<_> = header.split(' ').collect();
        if parts.len() != 5 || parts[0] != format!(":{}", change.mode) { return Err("Staged file mode differs from the proposal.".into()); }
        match &change.content {
            Some(content) => {
                let (_, oid) = wt_git.run(&["hash-object", "--stdin"], Some(content.as_bytes()), true)?;
                let oid = std::str::from_utf8(&oid).map_err(|_| "Invalid file hash.")?.trim();
                if parts[1] != change.mode || parts[3] != oid || parts[4] != "M" { return Err("Staged content differs from the approved proposal.".into()); }
            }
            None => if parts[1] != "000000" || parts[3] != "0000000000000000000000000000000000000000" || parts[4] != "D" {
                return Err("Staged deletion differs from the proposal.".into());
            }
        }
    }
    Ok(())
}

pub fn apply(prep: &Prepared, changes: &[Change]) -> Result<Vec<u8>, String> {
    let mut guards = PathGuards::new();
    guards.hold_ancestors(&prep.worktree)?;
    for file in &prep.inputs {
        guards.hold_parent(&prep.worktree, &file.path)?;
        if !changes.iter().any(|c| c.path == file.path && c.content.is_none()) {
            guards.hold(&check_file(&prep.worktree, &file.path)?, false)?;
        }
    }
    verify_materialized(prep, &[])?;
    verify_index(prep, &[])?;
    let wt_git = git(prep, linked_dir(prep)?, Some(prep.worktree.clone()));
    wt_git.run(&["read-tree", "--reset", &prep.base], None, true)?;
    for change in changes {
        let dest = check_file(&prep.worktree, &change.path)?;
        match &change.content {
            Some(content) => {
                fs::write(&dest, content.as_bytes()).map_err(|_| "Could not write proposed worktree file.")?;
                let (_, oid) = wt_git.run(&["hash-object", "-w", "--stdin"], Some(content.as_bytes()), true)?;
                let oid = std::str::from_utf8(&oid).map_err(|_| "Invalid Git object ID.")?.trim();
                if !valid_oid(oid) { return Err("Invalid Git object ID.".into()); }
                wt_git.run(&["update-index", "--add", "--cacheinfo", &change.mode, oid, &change.path], None, true)?;
            }
            None => {
                fs::remove_file(dest).map_err(|_| "Could not delete proposed worktree file.")?;
                wt_git.run(&["update-index", "--force-remove", "--", &change.path], None, true)?;
            }
        }
    }
    verify_materialized(prep, changes)?;
    verify_index(prep, changes)?;
    staged_patch(prep)
}

fn staged_patch(prep: &Prepared) -> Result<Vec<u8>, String> {
    let wt_git = git(prep, linked_dir(prep)?, Some(prep.worktree.clone()));
    let (_, patch) = wt_git.run(&["diff", "--cached", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", &prep.base, "--"], None, true)?;
    Ok(patch)
}

fn walk(root: &Path, relative: &Path, files: &mut HashSet<String>) -> Result<(), String> {
    let path = root.join(relative);
    if !metadata_safe(&path)?.is_dir() { return Err("Unsafe worktree directory.".into()); }
    for entry in fs::read_dir(path).map_err(|_| "Could not inspect private worktree.")? {
        let entry = entry.map_err(|_| "Could not inspect private worktree.")?;
        let rel = relative.join(entry.file_name());
        if rel == Path::new(".git") { continue; }
        let meta = metadata_safe(&entry.path())?;
        if meta.is_dir() { walk(root, &rel, files)?; }
        else if meta.is_file() {
            let name = rel.to_str().ok_or("Invalid worktree path.")?.replace('\\', "/");
            validate_path(&name)?;
            files.insert(name);
        } else { return Err("Unsafe file in private worktree.".into()); }
    }
    Ok(())
}

fn verify_materialized(prep: &Prepared, changes: &[Change]) -> Result<(), String> {
    let changes: HashMap<_, _> = changes.iter().map(|c| (c.path.as_str(), c)).collect();
    let mut expected = HashSet::new();
    for input in &prep.inputs {
        let value = changes.get(input.path.as_str()).map_or(Some(input.content.as_str()), |c| c.content.as_deref());
        if let Some(value) = value {
            let file = check_file(&prep.worktree, &input.path)?;
            if read_bounded(&file, MAX_FILE)? != value.as_bytes() { return Err("Private worktree changed after review.".into()); }
            expected.insert(input.path.clone());
        }
    }
    let mut actual = HashSet::new();
    walk(&prep.worktree, Path::new(""), &mut actual)?;
    if actual != expected { return Err("Private worktree contains unexpected files.".into()); }
    Ok(())
}

pub fn verify(prep: &Prepared, changes: &[Change], patch: &[u8]) -> Result<(), String> {
    let mut guards = PathGuards::new();
    guards.hold_ancestors(&prep.worktree)?;
    for input in &prep.inputs {
        guards.hold_parent(&prep.worktree, &input.path)?;
        if !changes.iter().any(|c| c.path == input.path && c.content.is_none()) {
            guards.hold(&check_file(&prep.worktree, &input.path)?, false)?;
        }
    }
    verify_materialized(prep, changes)?;
    verify_index(prep, changes)?;
    if staged_patch(prep)? != patch { return Err("Staged worktree changes differ from the approved proposal.".into()); }
    Ok(())
}

pub fn diff_check(prep: &Prepared) -> Result<(bool, String), String> {
    let wt_git = git(prep, linked_dir(prep)?, Some(prep.worktree.clone()));
    let (code, out) = wt_git.run(&["diff", "--cached", "--check", "--no-ext-diff", "--no-textconv", &prep.base, "--"], None, false)?;
    if code != 0 && code != 2 { return Err("Git diff check failed to run.".into()); }
    let text = String::from_utf8_lossy(&out).to_string();
    Ok((code == 0, if text.is_empty() { "No whitespace errors found.".into() } else { text }))
}

pub fn apply_repo(prep: &Prepared, changes: &[Change], patch: &[u8]) -> Result<(), String> {
    verify(prep, changes, patch)?;
    safe_ancestors(&prep.root)?;
    let mut guards = PathGuards::new();
    guards.hold_ancestors(&prep.root)?;
    let original_git = prep.root.join(".git");
    guards.hold(&original_git, true)?;
    for change in changes { guards.hold_parent(&prep.root, &change.path)?; }
    if !metadata_safe(&original_git)?.is_dir() || head(&original_git)? != prep.base { return Err("Original repository HEAD no longer matches the task base.".into()); }
    // Use a copy of the actual index, against the isolated config, to detect staged
    // changes too. Git never locks or updates the user's index.
    let index = read_bounded(&original_git.join("index"), 32 * 1024 * 1024)?;
    let isolated_index = prep.git_dir.join("index");
    fs::write(&isolated_index, &index).map_err(|_| "Could not inspect repository index.")?;
    let root_git = git(prep, prep.git_dir.clone(), Some(prep.root.clone()));
    reject_gitlinks(&root_git, &prep.base)?;
    let (_, flags) = root_git.run(&["ls-files", "-v", "-z"], None, true)?;
    if flags.split(|b| *b == 0).filter(|entry| !entry.is_empty()).any(|entry| entry.first() != Some(&b'H')) {
        return Err("Index flags such as skip-worktree or assume-unchanged are not supported.".into());
    }
    let (_, indexed) = root_git.run(&["ls-files", "--stage", "-z"], None, true)?;
    if indexed.split(|b| *b == 0).any(|entry| entry.starts_with(b"160000 ")) {
        return Err("Repository index contains an unsupported submodule.".into());
    }
    root_git.run(&["update-ref", "HEAD", &prep.base], None, true)?;
    let (code, status) = root_git.run(&["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all"], None, false)?;
    if code != 0 { return Err("Could not determine whether the original repository is clean.".into()); }
    if !status.is_empty() { return Err("Original repository must be clean before applying.".into()); }
    for c in changes { check_file(&prep.root, &c.path)?; }
    if head(&original_git)? != prep.base { return Err("Original repository HEAD changed before applying.".into()); }
    if !patch.is_empty() {
        root_git.run(&["apply", "--check", "--no-index", "-"], Some(patch), true)?;
        // Git apply must replace/delete destination files itself, so their handles
        // cannot remain locked. Parent handles are held, but a same-user process
        // may still race file contents, index or HEAD. Do not run on an actively
        // modified repository and do not treat this as isolation from local code.
        if head(&original_git)? != prep.base || read_bounded(&original_git.join("index"), 32 * 1024 * 1024)? != index {
            return Err("Original repository changed while checking the patch.".into());
        }
        root_git.run(&["apply", "--no-index", "-"], Some(patch), true)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_path;
    #[test]
    fn windows_paths_are_restricted() {
        assert!(validate_path("src/main.rs").is_ok());
        for p in ["../a", "/a", "a\\b", "a/.git/config", "a/.GIT/config", "a/file:stream", "CON.txt", "a/foo.", ".env.local", "secrets/token", "src/id_rsa"] {
            assert!(validate_path(p).is_err(), "{p}");
        }
    }

    #[cfg(windows)]
    mod lifecycle {
        use super::super::*;
        use crate::types::ModelFile;

        struct Fixture(PathBuf);
        impl Fixture {
            fn new() -> Self {
                pin_test_git_executable().expect("Git executable must be pinned before fixture CWD changes");
                let root = std::env::temp_dir().join(format!("agentos-test-{}", Uuid::new_v4()));
                fs::create_dir(&root).unwrap();
                fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
                fs::write(root.join("delete.txt"), "remove me\n").unwrap();
                fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
                Self::command(&root, &["init", "--quiet"]);
                Self::command(&root, &["-c", "core.autocrlf=false", "add", "."]);
                Self::command(&root, &["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "core.hooksPath=NUL", "commit", "--quiet", "-m", "base"]);
                Self(root)
            }
            fn command(root: &Path, args: &[&str]) {
                let status = Command::new(test_git_executable().unwrap()).current_dir(root).env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "NUL").args(args).stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap();
                assert!(status.success(), "fixture Git command failed");
            }
            fn prepare(&self, paths: &[&str]) -> Prepared {
                prepare(self.0.to_str().unwrap(), &paths.iter().map(|s| s.to_string()).collect::<Vec<_>>(), &Uuid::new_v4().to_string()).unwrap()
            }
        }
        impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

        fn model() -> ModelProposal {
            ModelProposal { summary: "Replace and delete".into(), files: vec![
                ModelFile { path: "a.txt".into(), action: "replace".into(), content: Some("one\nthree\n".into()) },
                ModelFile { path: "delete.txt".into(), action: "delete".into(), content: None },
            ] }
        }

        #[test]
        fn complete_review_approve_check_and_apply() {
            let fixture = Fixture::new();
            let prep = fixture.prepare(&["a.txt", "delete.txt"]);
            let (_, changes, preview) = proposal(&prep, model()).unwrap();
            assert!(preview.contains("-two") && preview.contains("+three"));
            assert!(preview.contains("deleted file mode") && preview.contains("/dev/null"));
            assert_eq!(fs::read_to_string(prep.worktree.join("a.txt")).unwrap(), "one\ntwo\n");
            assert!(prep.worktree.join("delete.txt").exists());
            let patch = apply(&prep, &changes).unwrap();
            assert!(!patch.is_empty());
            assert!(!prep.worktree.join("delete.txt").exists());
            assert_eq!(fs::read_to_string(fixture.0.join("a.txt")).unwrap(), "one\ntwo\n");
            assert!(diff_check(&prep).unwrap().0);
            verify(&prep, &changes, &patch).unwrap();
            apply_repo(&prep, &changes, &patch).unwrap_or_else(|e| panic!("apply_repo failed: {e}"));
            assert_eq!(fs::read_to_string(fixture.0.join("a.txt")).unwrap(), "one\nthree\n");
            assert!(!fixture.0.join("delete.txt").exists());
            let _ = fs::remove_dir_all(prep.git_dir.parent().unwrap());
        }

        #[test]
        fn rejects_unlisted_and_worktree_tampering() {
            let fixture = Fixture::new();
            let prep = fixture.prepare(&["a.txt", "delete.txt"]);
            let unknown = ModelProposal { summary: String::new(), files: vec![ModelFile { path: "not-selected.txt".into(), action: "replace".into(), content: Some("oops".into()) }] };
            assert!(proposal(&prep, unknown).is_err());
            let (_, changes, _) = proposal(&prep, model()).unwrap();
            let patch = apply(&prep, &changes).unwrap();
            fs::write(prep.worktree.join("extra.txt"), "unreviewed").unwrap();
            assert!(verify(&prep, &changes, &patch).is_err());
            fs::remove_file(prep.worktree.join("extra.txt")).unwrap();
            fs::write(prep.worktree.join("a.txt"), "tampered").unwrap();
            assert!(apply_repo(&prep, &changes, &patch).is_err());
            let _ = fs::remove_dir_all(prep.git_dir.parent().unwrap());
        }

        #[test]
        fn ignores_fake_git_executable_in_worktree() {
            let fixture = Fixture::new();
            let prep = fixture.prepare(&["a.txt"]);
            fs::write(prep.worktree.join("git.exe"), b"not an executable").unwrap();
            let executable = trusted_git_path(&[&prep.worktree, &fixture.0]).unwrap();
            assert!(!executable.starts_with(&prep.worktree));
            assert!(!executable.starts_with(&fixture.0));
            let wt = git(&prep, linked_dir(&prep).unwrap(), Some(prep.worktree.clone()));
            assert!(wt.run(&["--version"], None, true).is_ok());
            let _ = fs::remove_dir_all(prep.git_dir.parent().unwrap());
        }

        #[test]
        fn rejects_unapproved_index_changes_before_approval() {
            let fixture = Fixture::new();
            let prep = fixture.prepare(&["a.txt"]);
            let p = ModelProposal { summary: "selected only".into(), files: vec![ModelFile { path: "a.txt".into(), action: "replace".into(), content: Some("changed\n".into()) }] };
            let (_, changes, _) = proposal(&prep, p).unwrap();
            let wt = git(&prep, linked_dir(&prep).unwrap(), Some(prep.worktree.clone()));
            wt.run(&["update-index", "--force-remove", "--", "delete.txt"], None, true).unwrap();
            assert!(apply(&prep, &changes).is_err());
            assert_eq!(fs::read_to_string(prep.worktree.join("a.txt")).unwrap(), "one\ntwo\n");
            let _ = fs::remove_dir_all(prep.git_dir.parent().unwrap());
        }

        #[test]
        fn rejects_submodule_trees() {
            let fixture = Fixture::new();
            let base = head(&fixture.0.join(".git")).unwrap();
            Fixture::command(&fixture.0, &["update-index", "--add", "--cacheinfo", "160000", &base, "submodule"]);
            Fixture::command(&fixture.0, &["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "core.hooksPath=NUL", "commit", "--quiet", "-m", "gitlink"]);
            assert!(prepare(fixture.0.to_str().unwrap(), &["a.txt".into()], &Uuid::new_v4().to_string()).is_err());
        }

        #[test]
        fn rejects_hardlinked_uploads() {
            let fixture = Fixture::new();
            let link = fixture.0.join("a-link.txt");
            fs::hard_link(fixture.0.join("a.txt"), &link).unwrap();
            assert!(prepare(fixture.0.to_str().unwrap(), &["a.txt".into()], &Uuid::new_v4().to_string()).is_err());
        }

        #[test]
        fn rejects_dirty_original_and_changed_head() {
            let fixture = Fixture::new();
            let prep = fixture.prepare(&["a.txt", "delete.txt"]);
            let (_, changes, _) = proposal(&prep, model()).unwrap();
            let patch = apply(&prep, &changes).unwrap();
            fs::write(fixture.0.join("untracked.txt"), "dirty").unwrap();
            assert!(apply_repo(&prep, &changes, &patch).is_err());
            fs::remove_file(fixture.0.join("untracked.txt")).unwrap();
            Fixture::command(&fixture.0, &["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "core.hooksPath=NUL", "commit", "--quiet", "--allow-empty", "-m", "new head"]);
            assert!(apply_repo(&prep, &changes, &patch).is_err());
            let _ = fs::remove_dir_all(prep.git_dir.parent().unwrap());
        }

        #[test]
        fn rejects_ignored_and_modified_uploads() {
            let fixture = Fixture::new();
            fs::write(fixture.0.join("ignored.txt"), "do not upload").unwrap();
            let args = vec!["ignored.txt".into()];
            assert!(prepare(fixture.0.to_str().unwrap(), &args, &Uuid::new_v4().to_string()).is_err());
            fs::write(fixture.0.join("a.txt"), "local changes").unwrap();
            let args = vec!["a.txt".into()];
            assert!(prepare(fixture.0.to_str().unwrap(), &args, &Uuid::new_v4().to_string()).is_err());
        }
    }
}
