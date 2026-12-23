//! What the UI shows about a workspace: its git branch and where it lives.
//!
//! The branch is read from the repository's `HEAD` file rather than by
//! running git, so showing it costs one small file read and needs no git.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::env_resolver;
use crate::files::ensure_known_workspace;
use crate::store::AppStore;

/// Locates git, preferring the login shell's `PATH`.
///
/// An app launched from Finder or the Dock does not inherit the user's shell
/// `PATH`, so a Homebrew-installed git would be invisible without this. The
/// bare name is kept as a fallback so the process `PATH` still gets a chance.
pub(crate) fn git_binary() -> PathBuf {
    env_resolver::find_binary_in_user_path("git").unwrap_or_else(|| PathBuf::from("git"))
}

/// How many characters of a commit a detached `HEAD` is shown with.
const SHORT_COMMIT_LEN: usize = 7;

/// A workspace's folder line ("~/developer") and its branch, if it is a repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDetails {
    pub location: String,
    pub branch: Option<String>,
    /// Whether the repository has a remote on github.com, which is where pull
    /// requests and the GitHub CLI matter.
    pub has_github_remote: bool,
}

/// The `.git` directory of the repository `dir` is in, following the `.git`
/// file a worktree or submodule has in place of a directory.
pub(crate) fn git_dir_of(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().find_map(|folder| {
        let dot_git = folder.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        let pointer = fs::read_to_string(&dot_git).ok()?;
        let target = pointer.trim().strip_prefix("gitdir:")?.trim();
        Some(folder.join(target))
    })
}

/// The checked-out branch of the repository `dir` is in, or a short commit
/// when `HEAD` is detached; `None` outside a repository.
pub fn branch_of(dir: &Path) -> Option<String> {
    let head = fs::read_to_string(git_dir_of(dir)?.join("HEAD")).ok()?;
    let head = head.trim();
    if let Some(reference) = head.strip_prefix("ref:") {
        let reference = reference.trim();
        return Some(
            reference
                .strip_prefix("refs/heads/")
                .unwrap_or(reference)
                .to_string(),
        );
    }
    let is_commit = head.len() >= SHORT_COMMIT_LEN && head.chars().all(|c| c.is_ascii_hexdigit());
    is_commit.then(|| head[..SHORT_COMMIT_LEN].to_string())
}

/// The host of a git remote URL: `https://github.com/o/r`, `ssh://git@github.com:22/o/r`,
/// `git@github.com:o/r` and `github.com:o/r` all give `github.com`.
fn remote_host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let authority = rest.split('/').next().unwrap_or("");
    let host_and_port = authority.rsplit('@').next().unwrap_or("");
    host_and_port.split(':').next().unwrap_or("")
}

/// Whether a remote's URL is on github.com, straight or through an SSH alias for a second account
/// (`Host github.com-work` in `~/.ssh/config`). `https` has no aliases, so there only the host counts.
fn is_github_url(url: &str) -> bool {
    let host = remote_host(url).to_ascii_lowercase();
    if host == "github.com" {
        return true;
    }
    let is_ssh = url
        .split_once("://")
        .is_none_or(|(scheme, _)| scheme == "ssh");
    // An alias has no dot of its own; `github-mirror.example.org` is another server.
    let label = host.strip_prefix("github").map(|rest| {
        rest.strip_prefix(".com")
            .unwrap_or(rest)
            .strip_prefix('-')
            .unwrap_or(".")
    });
    is_ssh && label.is_some_and(|label| !label.is_empty() && !label.contains('.'))
}

/// The owner in a github.com address, in lower case; `None` for any other address.
fn github_owner(url: &str) -> Option<String> {
    if !is_github_url(url) {
        return None;
    }
    let path = match url.split_once("://") {
        Some((_, rest)) => rest.split_once('/')?.1,
        None => url.split_once(':')?.1,
    };
    let owner = path.trim_start_matches('/').split('/').next()?;
    (!owner.is_empty()).then(|| owner.to_ascii_lowercase())
}

/// The settings in a git `config` file under `[<section> "<name>"]`, as (name, key in lower case,
/// value).
fn named_settings<'a>(
    config: &'a str,
    section: &'a str,
) -> impl Iterator<Item = (&'a str, String, &'a str)> {
    let mut name = None;
    config.lines().map(str::trim).filter_map(move |line| {
        if let Some(header) = line.strip_prefix('[') {
            name = header
                .strip_prefix(section)
                .and_then(|rest| rest.trim().strip_prefix('"')?.strip_suffix("\"]"));
            return None;
        }
        let name = name.filter(|_| !line.starts_with(['#', ';']))?;
        let (key, value) = line.split_once('=')?;
        let value = value.trim().trim_matches('"');
        Some((name, key.trim().to_ascii_lowercase(), value))
    })
}

/// Whether a git `config` file has a remote whose URL is on github.com.
pub fn remotes_include_github(config: &str) -> bool {
    named_settings(config, "remote").any(|(_, key, value)| key == "url" && is_github_url(value))
}

/// Whose repositories a git `config` file works with: what tells a pull request from the user's own
/// fork, or one they checked out, from a stranger's whose branch happens to have the same name.
#[derive(Debug, Clone, Default)]
pub struct GithubRemotes {
    /// The owners in the remotes' github.com addresses, in lower case.
    owners: BTreeSet<String>,
    /// What each branch's own section names: a remote or its address, and the ref it follows.
    /// `gh pr checkout` writes the fork's address there, or `refs/pull/<number>/head`.
    branches: BTreeMap<String, Vec<String>>,
}

impl GithubRemotes {
    pub fn from_config(config: &str) -> Self {
        let owners = named_settings(config, "remote")
            .filter(|(_, key, _)| key == "url" || key == "pushurl")
            .filter_map(|(_, _, url)| github_owner(url))
            .collect();
        let mut branches: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (branch, _, value) in named_settings(config, "branch")
            .filter(|(_, key, _)| ["remote", "pushremote", "merge"].contains(&key.as_str()))
        {
            let named = branches.entry(branch.to_string()).or_default();
            named.push(value.to_string());
        }
        Self { owners, branches }
    }

    /// The remotes of the repository `dir` is in, read without running git.
    pub fn of(dir: &Path) -> Self {
        git_dir_of(dir)
            .and_then(|git_dir| fs::read_to_string(config_path_of(&git_dir)).ok())
            .map(|config| Self::from_config(&config))
            .unwrap_or_default()
    }

    /// Whether pull request `number`, whose head is `branch` in `owner`'s fork, is one the user
    /// works on here.
    pub fn include_fork(&self, owner: &str, branch: &str, number: u64) -> bool {
        let owner = owner.to_ascii_lowercase();
        let checked_out = format!("refs/pull/{number}/head");
        self.owners.contains(&owner)
            || self.branches.get(branch).is_some_and(|named| {
                named.iter().any(|value| {
                    *value == checked_out || github_owner(value).as_ref() == Some(&owner)
                })
            })
    }
}

/// The `config` file of the repository whose `.git` directory is `git_dir`: a
/// linked worktree's `.git/worktrees/<name>` points to the main one's through
/// its `commondir` file.
fn config_path_of(git_dir: &Path) -> PathBuf {
    let common_dir = fs::read_to_string(git_dir.join("commondir"))
        .ok()
        .map_or_else(
            || git_dir.to_path_buf(),
            |relative| git_dir.join(relative.trim()),
        );
    common_dir.join("config")
}

/// Whether the repository `dir` is in has a remote on github.com; false outside
/// a repository. Read from git's `config` file, without running git.
pub fn has_github_remote(dir: &Path) -> bool {
    git_dir_of(dir)
        .and_then(|git_dir| fs::read_to_string(config_path_of(&git_dir)).ok())
        .is_some_and(|config| remotes_include_github(&config))
}

/// The folder that holds `path`, with the home folder shown as `~`.
pub fn display_location(path: &Path, home: Option<&Path>) -> String {
    let parent = path.parent().unwrap_or(path);
    match home.and_then(|home| parent.strip_prefix(home).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Some(rest) => format!("~/{}", rest.display()),
        None => parent.display().to_string(),
    }
}

/// The folder line and branch shown for one of the user's workspaces.
#[tauri::command(async)]
pub fn workspace_details(
    store: State<'_, AppStore>,
    path: String,
) -> Result<WorkspaceDetails, String> {
    ensure_known_workspace(&path, |p| store.is_known_workspace(p))?;
    let path = Path::new(&path);
    let home = std::env::var_os("HOME").map(PathBuf::from);
    Ok(WorkspaceDetails {
        location: display_location(path, home.as_deref()),
        branch: branch_of(path),
        has_github_remote: has_github_remote(path),
    })
}
