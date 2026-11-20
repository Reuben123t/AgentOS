use serde::Serialize;
use std::{cmp::Ordering, fs, path::Path};

const ENTRY_LIMIT: usize = 500;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub size: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<FileEntry>,
}

// Paths passed to the filesystem and Explorer must be fully qualified. In
// particular, Windows drive-relative paths such as C:folder are not absolute.
fn valid_path(path: &str) -> bool {
    !path.contains('\0') && Path::new(path).is_absolute()
}

#[tauri::command]
pub fn files_home() -> Result<String, String> {
    let home = std::env::var_os("USERPROFILE")
        .ok_or_else(|| "Could not determine the home directory.".to_string())?;
    let home = home.to_string_lossy().into_owned();
    if !valid_path(&home) {
        return Err("Could not determine the home directory.".into());
    }
    Ok(home)
}

struct RankedEntry {
    entry: FileEntry,
    lowercase_name: String,
}

fn compare_entries(a: &RankedEntry, b: &RankedEntry) -> Ordering {
    // Fold case for normal Windows browsing, and use the original name and
    // path as deterministic tie-breakers.
    (!a.entry.is_directory)
        .cmp(&(!b.entry.is_directory))
        .then_with(|| a.lowercase_name.cmp(&b.lowercase_name))
        .then_with(|| a.entry.name.cmp(&b.entry.name))
        .then_with(|| a.entry.path.cmp(&b.entry.path))
}

#[tauri::command]
pub fn files_list(path: String) -> Result<FileListing, String> {
    if !valid_path(&path) {
        return Err("An absolute directory path is required.".into());
    }

    let directory = Path::new(&path);
    let reader = fs::read_dir(directory)
        .map_err(|_| "Could not read the directory.".to_string())?;
    let mut entries: Vec<RankedEntry> = Vec::new();

    for result in reader {
        let item = result.map_err(|_| "Could not read the directory.".to_string())?;
        let item_path = item.path();
        // Never follow a directory entry's symlink merely to classify it.
        let metadata = fs::symlink_metadata(&item_path)
            .map_err(|_| "Could not read a directory entry.".to_string())?;
        let kind = metadata.file_type();
        let is_directory = kind.is_dir() && !kind.is_symlink();
        let name = item.file_name().to_string_lossy().into_owned();
        let ranked = RankedEntry {
            lowercase_name: name.to_lowercase(),
            entry: FileEntry {
                name,
                path: item_path.to_string_lossy().into_owned(),
                is_directory,
                size: if kind.is_file() && !kind.is_symlink() {
                    Some(metadata.len())
                } else {
                    None
                },
            },
        };

        // Keep the first 500 in sorted order, rather than collecting an
        // unbounded directory or returning an arbitrary read_dir prefix.
        let index = entries
            .binary_search_by(|existing| compare_entries(existing, &ranked))
            .unwrap_or_else(|index| index);
        if index < ENTRY_LIMIT {
            entries.insert(index, ranked);
            if entries.len() > ENTRY_LIMIT {
                entries.pop();
            }
        }
    }

    Ok(FileListing {
        parent: directory.parent().map(|parent| parent.to_string_lossy().into_owned()),
        path,
        entries: entries.into_iter().map(|ranked| ranked.entry).collect(),
    })
}

#[tauri::command]
pub fn files_open(path: String) -> Result<(), String> {
    if !valid_path(&path) {
        return Err("An absolute path is required.".into());
    }

    #[cfg(windows)]
    {
        let metadata = fs::symlink_metadata(&path)
            .map_err(|_| "Could not open the item in Explorer.".to_string())?;
        let kind = metadata.file_type();
        let windows_dir = std::env::var_os("SystemRoot")
            .ok_or_else(|| "Could not launch Explorer.".to_string())?;
        let windows_dir = Path::new(&windows_dir);
        if !windows_dir.is_absolute() {
            return Err("Could not launch Explorer.".into());
        }
        let mut explorer = std::process::Command::new(windows_dir.join("explorer.exe"));
        if !kind.is_dir() || kind.is_symlink() {
            explorer.arg("/select,");
        }
        explorer.arg(&path);
        explorer.spawn().map_err(|_| "Could not launch Explorer.".to_string())?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        Err("Opening items in Explorer is only supported on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::PathBuf, sync::atomic::{AtomicU64, Ordering as AtomicOrdering}};

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let mut path = std::env::temp_dir();
            path.push(format!(
                "agentos-files-test-{}-{}",
                std::process::id(),
                NEXT_ID.fetch_add(1, AtomicOrdering::Relaxed)
            ));
            fs::create_dir(&path).expect("create test directory");
            Self(path)
        }

        fn path_string(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_directories_first_including_dotfiles_and_sizes() {
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("Zoo")).unwrap();
        fs::create_dir(dir.0.join("alpha")).unwrap();
        fs::write(dir.0.join(".hidden"), b"hidden").unwrap();
        fs::write(dir.0.join("beta.txt"), b"1234").unwrap();
        let listing = files_list(dir.path_string()).unwrap();
        assert_eq!(listing.path, dir.path_string());
        assert_eq!(listing.parent, dir.0.parent().map(|p| p.to_string_lossy().into_owned()));
        assert_eq!(listing.entries.iter().map(|entry| entry.name.as_str()).collect::<Vec<_>>(),
            vec!["alpha", "Zoo", ".hidden", "beta.txt"]);
        assert!(listing.entries[0].is_directory);
        assert_eq!(listing.entries[0].size, None);
        assert!(!listing.entries[2].is_directory);
        assert_eq!(listing.entries[2].size, Some(6));
        assert_eq!(listing.entries[3].size, Some(4));
        assert_eq!(listing.entries[3].path, dir.0.join("beta.txt").to_string_lossy());
    }

    #[test]
    fn listing_is_limited_after_sorting() {
        let dir = TestDir::new();
        for index in (0..520).rev() {
            fs::write(dir.0.join(format!("file-{index:03}")), b"").unwrap();
        }
        fs::create_dir(dir.0.join("zzz-directory")).unwrap();
        let listing = files_list(dir.path_string()).unwrap();
        assert_eq!(listing.entries.len(), ENTRY_LIMIT);
        assert_eq!(listing.entries[0].name, "zzz-directory");
        assert_eq!(listing.entries[1].name, "file-000");
        assert_eq!(listing.entries[499].name, "file-498");
    }

    #[test]
    fn rejects_relative_nul_and_missing_paths_without_exposing_them() {
        assert!(files_list("relative/path".into()).is_err());
        assert!(files_list("relative\0path".into()).is_err());
        assert!(files_open("relative/path".into()).is_err());
        let dir = TestDir::new();
        let missing = dir.0.join("private-missing-name").to_string_lossy().into_owned();
        let error = files_list(missing).unwrap_err();
        assert!(!error.contains("private-missing-name"));
    }

    #[cfg(unix)]
    #[test]
    fn directory_symlinks_are_not_directories() {
        use std::os::unix::fs::symlink;
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("target")).unwrap();
        symlink(dir.0.join("target"), dir.0.join("link")).unwrap();
        let listing = files_list(dir.path_string()).unwrap();
        let link = listing.entries.iter().find(|entry| entry.name == "link").unwrap();
        assert!(!link.is_directory);
        assert_eq!(link.size, None);
    }

    #[cfg(windows)]
    #[test]
    fn directory_symlinks_are_not_directories_when_supported() {
        use std::os::windows::fs::symlink_dir;
        let dir = TestDir::new();
        fs::create_dir(dir.0.join("target")).unwrap();
        // Creating symlinks can require privileges or Developer Mode.
        if symlink_dir(dir.0.join("target"), dir.0.join("link")).is_err() {
            return;
        }
        let listing = files_list(dir.path_string()).unwrap();
        let link = listing.entries.iter().find(|entry| entry.name == "link").unwrap();
        assert!(!link.is_directory);
        assert_eq!(link.size, None);
    }
}
