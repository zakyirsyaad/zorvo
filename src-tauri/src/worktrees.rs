//! Git worktrees that give a session its own checkout of a repository.
//!
//! Each worktree gets a new branch, `agent/<title>`, made from the
//! repository's current HEAD or a local branch the user picked, so agents working in the same repository at the
//! same time never edit the same files. Worktrees live in the app's data
//! folder rather than inside the repository, so nothing needs ignoring there.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::branches::ensure_local_branch;
use crate::files::ensure_known_workspace;
use crate::git_command::{change_git, output_of, read_command};
use crate::git_info::git_binary;
use crate::store::AppStore;

/// The prefix of every branch a session worktree is made on.
const BRANCH_PREFIX: &str = "agent/";
/// The longest a branch name's title part gets, in characters.
const MAX_SLUG_LEN: usize = 40;
/// How many numbered names to try (`fix-login`, `fix-login-2`, …) before random ones. Titles in a
/// script without Latin letters all share one name, and branches outlive their sessions.
const NUMBERED_NAMES: usize = 9;
/// How many names with a random ending to try after those.
const RANDOM_NAMES: usize = 20;
/// Folders and files git ignores that a tool makes again: dependencies, build output and caches.
/// Any other ignored file in a worktree may be the user's only copy.
const REMADE_NAMES: [&str; 27] = [
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "coverage",
    "vendor",
    "venv",
    ".venv",
    ".tox",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".next",
    ".nuxt",
    ".output",
    ".svelte-kit",
    ".turbo",
    ".vite",
    ".parcel-cache",
    ".cache",
    ".gradle",
    "DerivedData",
    "Pods",
    ".DS_Store",
    ".eslintcache",
];
const REMADE_ENDINGS: [&str; 2] = [".tsbuildinfo", ".pyc"];
/// How many ignored files a refusal names.
const MAX_NAMED_FILES: usize = 3;

/// A session's worktree: its root, the folder the agent runs in, and its branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWorktree {
    /// The worktree's root folder.
    pub path: String,
    /// Where the agent runs: the root, or the subfolder the workspace was.
    pub cwd: String,
    pub branch: String,
    /// The commit the worktree was made from: what its changes are counted against.
    pub start_commit: String,
}

/// A branch-safe name from a session title: lowercase ASCII words joined by dashes.
pub fn branch_slug(title: &str) -> String {
    let dashed: String = title
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let words: Vec<&str> = dashed.split('-').filter(|w| !w.is_empty()).collect();
    let mut slug = String::new();
    for word in words {
        let extra = if slug.is_empty() {
            word.len()
        } else {
            word.len() + 1
        };
        if slug.len() + extra > MAX_SLUG_LEN {
            break;
        }
        if !slug.is_empty() {
            slug.push('-');
        }
        slug.push_str(word);
    }
    if slug.is_empty() {
        // A first word longer than the limit is cut rather than dropped.
        slug = dashed
            .trim_matches('-')
            .chars()
            .take(MAX_SLUG_LEN)
            .collect();
    }
    if slug.is_empty() {
        "session".to_string()
    } else {
        slug
    }
}

/// Runs a git command that only reads in `dir` and returns its trimmed output, or its error message.
pub(crate) fn run_git(git: &Path, dir: &Path, args: &[&str]) -> Result<String, String> {
    output_of(read_command(git, dir, args), &[0]).map(|out| out.trim().to_string())
}

pub(crate) fn branch_exists(git: &Path, repo: &Path, branch: &str) -> bool {
    run_git(
        git,
        repo,
        &[
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    )
    .is_ok()
}

/// Six hex digits, for a name whose numbered forms are taken.
fn random_ending() -> Option<String> {
    let mut bytes = [0u8; 3];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Makes a worktree of the repository `workspace` is in, on a new branch
/// named after `title`, under `root`.
pub fn create_worktree(
    git: &Path,
    workspace: &Path,
    root: &Path,
    title: &str,
) -> Result<SessionWorktree, String> {
    create_worktree_from(git, workspace, root, title, None)
}

/// Like [`create_worktree`], but the new branch starts from the local branch
/// `base` when one is given, instead of the repository's current `HEAD`.
pub fn create_worktree_from(
    git: &Path,
    workspace: &Path,
    root: &Path,
    title: &str,
    base: Option<&str>,
) -> Result<SessionWorktree, String> {
    let toplevel = run_git(git, workspace, &["rev-parse", "--show-toplevel"])
        .map(PathBuf::from)
        .map_err(|_| format!("{} is not a git repository", workspace.display()))?;
    let workspace = workspace
        .canonicalize()
        .map_err(|e| format!("{}: {e}", workspace.display()))?;
    let toplevel = toplevel
        .canonicalize()
        .map_err(|e| format!("{}: {e}", toplevel.display()))?;
    let subfolder = workspace
        .strip_prefix(&toplevel)
        .unwrap_or(Path::new(""))
        .to_path_buf();
    let repo_name = toplevel
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if let Some(base) = base {
        ensure_local_branch(git, &toplevel, base)?;
    }
    let start = base.unwrap_or("HEAD");
    // A worktree checks out the last commit: a folder that exists only in
    // uncommitted or ignored files would be missing there.
    if !subfolder.as_os_str().is_empty() {
        let spec = format!("{start}:{}", subfolder.to_string_lossy());
        if run_git(git, &toplevel, &["cat-file", "-e", &spec]).is_err() {
            return Err(match base {
                Some(base) => format!(
                    "{} is not on {base}, so a worktree of it would not have it",
                    subfolder.display()
                ),
                None => format!(
                    "{} is not in the last commit, so a worktree would not have it",
                    subfolder.display()
                ),
            });
        }
    }

    let slug = branch_slug(title);
    let numbered = (1..=NUMBERED_NAMES).map(|n| {
        if n == 1 {
            slug.clone()
        } else {
            format!("{slug}-{n}")
        }
    });
    let random =
        (0..RANDOM_NAMES).filter_map(|_| random_ending().map(|end| format!("{slug}-{end}")));
    let (branch, path) = numbered
        .chain(random)
        .map(|name| {
            (
                format!("{BRANCH_PREFIX}{name}"),
                root.join(&repo_name).join(&name),
            )
        })
        .find(|(branch, path)| !path.exists() && !branch_exists(git, &toplevel, branch))
        .ok_or_else(|| format!("No free branch name for {slug:?}"))?;

    fs::create_dir_all(path.parent().unwrap_or(root))
        .map_err(|e| format!("Could not create {}: {e}", root.display()))?;
    let path_arg = path.to_string_lossy().to_string();
    // The branch is made on its own first, so a failure here means it was not
    // ours (the name was taken in the meantime) and nothing is deleted. Once
    // it is made, it is ours to remove if the worktree cannot be added:
    // `worktree add -b` leaves its new branch behind when it fails.
    change_git(git, &toplevel, &["branch", "--no-track", &branch, start])
        .map_err(|e| format!("Could not create the worktree: {e}"))?;
    if let Err(error) = change_git(git, &toplevel, &["worktree", "add", &path_arg, &branch]) {
        let error = format!("Could not create the worktree: {error}");
        return Err(
            match change_git(git, &toplevel, &["branch", "-D", &branch]) {
                Ok(_) => error,
                Err(undo) => format!("{error}; the branch {branch} was left behind: {undo}"),
            },
        );
    }

    let cwd = if subfolder.as_os_str().is_empty() {
        path.clone()
    } else {
        path.join(&subfolder)
    };
    let mut worktree = SessionWorktree {
        path: path_arg,
        cwd: cwd.to_string_lossy().to_string(),
        branch,
        start_commit: String::new(),
    };
    match run_git(git, &path, &["rev-parse", "HEAD"]) {
        Ok(commit) => {
            worktree.start_commit = commit;
            Ok(worktree)
        }
        // No session will own it, so it is undone rather than left behind.
        Err(error) => Err(match discard_worktree(git, &toplevel, &worktree) {
            Ok(()) => format!("Could not read the worktree's commit: {error}"),
            Err(undo) => format!(
                "Could not read the worktree's commit: {error}; the worktree at {} was left behind: {undo}",
                worktree.path
            ),
        }),
    }
}

/// True for an ignored file or folder a tool makes again, such as `packages/web/node_modules/`.
fn is_remade(path: &str) -> bool {
    path.split('/').any(|part| REMADE_NAMES.contains(&part))
        || REMADE_ENDINGS.iter().any(|ending| path.ends_with(ending))
}

/// What in the worktree at `path` would be lost with it: an error that says so, or `Ok` when
/// everything there is committed or can be made again.
fn ensure_nothing_is_lost(git: &Path, path: &Path) -> Result<(), String> {
    // The flags win over the user's own `status.showUntrackedFiles`. `matching` lists an ignored
    // folder as one entry, so `node_modules` costs one line.
    let listed = run_git(
        git,
        path,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=matching",
        ],
    )?;
    let entries: Vec<&str> = listed.split('\0').filter(|e| !e.is_empty()).collect();
    if entries.iter().any(|entry| !entry.starts_with("!! ")) {
        return Err(format!(
            "{} has uncommitted changes, so it was kept",
            path.display()
        ));
    }
    let ignored: Vec<&str> = entries
        .iter()
        .filter_map(|entry| entry.strip_prefix("!! "))
        .filter(|file| !is_remade(file))
        .collect();
    if ignored.is_empty() {
        return Ok(());
    }
    let named = ignored[..ignored.len().min(MAX_NAMED_FILES)].join(", ");
    let more = ignored.len().saturating_sub(MAX_NAMED_FILES);
    let rest = if more > 0 {
        format!(" and {more} more")
    } else {
        String::new()
    };
    Err(format!(
        "{} holds files git ignores ({named}{rest}), so it was kept",
        path.display()
    ))
}

/// Removes a session worktree that holds nothing uncommitted and no ignored file but dependencies
/// and build output; its branch, with any commits on it, stays in the repository.
///
/// `path` must lie inside one of `roots`, the folders session worktrees are made in.
pub fn remove_worktree(
    git: &Path,
    repo: &Path,
    roots: &[PathBuf],
    path: &Path,
) -> Result<(), String> {
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("{}: {e}", path.display()))?;
    // A root that does not exist holds no session worktree to remove.
    let inside_a_root = roots
        .iter()
        .filter_map(|root| root.canonicalize().ok())
        .any(|root| canonical != root && canonical.starts_with(&root));
    if !inside_a_root {
        return Err(format!("{} is not a session worktree", path.display()));
    }
    ensure_nothing_is_lost(git, &canonical)?;
    let path_arg = canonical.to_string_lossy().to_string();
    change_git(git, repo, &["worktree", "remove", &path_arg]).map(|_| ())
}

/// Makes a worktree for a new session in the workspace `repo_path`, from
/// the local branch `base_branch` when one is given.
#[tauri::command(async)]
pub fn create_session_worktree(
    store: State<'_, AppStore>,
    repo_path: String,
    title: String,
    base_branch: Option<String>,
) -> Result<SessionWorktree, String> {
    ensure_known_workspace(&repo_path, |p| store.is_known_workspace(p))?;
    let worktree = create_worktree_from(
        &git_binary(),
        Path::new(&repo_path),
        &store.worktrees_root(),
        &title,
        base_branch.as_deref(),
    )?;
    // The Files panel and branch line read it before the session's state save lands.
    if let Err(error) = store.remember_workspace(&worktree.cwd) {
        // No session will own it, so it is undone rather than left behind.
        return Err(
            match discard_worktree(&git_binary(), Path::new(&repo_path), &worktree) {
                Ok(()) => error,
                Err(undo) => format!(
                    "{error}; the worktree at {} was left behind: {undo}",
                    worktree.path
                ),
            },
        );
    }
    Ok(worktree)
}

/// Undoes a worktree no session got: its checkout and its still-empty branch.
fn discard_worktree(git: &Path, repo: &Path, worktree: &SessionWorktree) -> Result<(), String> {
    change_git(
        git,
        repo,
        &["worktree", "remove", "--force", &worktree.path],
    )?;
    change_git(git, repo, &["branch", "-D", &worktree.branch]).map(|_| ())
}

/// Removes a deleted session's worktree, unless something in it would be lost.
#[tauri::command(async)]
pub fn remove_session_worktree(
    store: State<'_, AppStore>,
    repo_path: String,
    path: String,
) -> Result<(), String> {
    ensure_known_workspace(&repo_path, |p| store.is_known_workspace(p))?;
    remove_worktree(
        &git_binary(),
        Path::new(&repo_path),
        &store.worktree_roots(),
        Path::new(&path),
    )
}
