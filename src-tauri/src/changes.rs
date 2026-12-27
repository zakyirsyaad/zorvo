//! The uncommitted changes in a session's repository: listing them, showing
//! one file's diff, and committing a chosen set of files.
//!
//! Every path the UI sends back is checked against what `git status` reports,
//! and git reads paths literally, so a file named `*.txt` is that file alone.

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::thread;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::diff_stats::{base_commit, changes_since, checked_commit, DiffTarget};
use crate::files::ensure_known_workspace;
use crate::git_command::{change_git, literal, output_of, read_command};
use crate::git_info::{git_binary, git_dir_of};
use crate::store::AppStore;

/// The longest diff sent to the UI, in characters; a bigger one is cut.
const MAX_DIFF_CHARS: usize = 200_000;
/// How much of git's diff output is read at most: enough for the longest
/// diff in any text, and a bound on memory however big the file is.
const MAX_DIFF_BYTES: usize = MAX_DIFF_CHARS * 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    /// Both sides of a merge changed it, and nobody has resolved it yet.
    Conflicted,
}

/// One changed file, its path relative to the repository's root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// Where a renamed file came from.
    pub old_path: Option<String>,
    pub kind: ChangeKind,
}

/// Runs a git command that only reads in `dir`; `ok_codes` are the exit codes that mean success.
pub(crate) fn run_git_with(
    git: &Path,
    dir: &Path,
    args: &[&str],
    ok_codes: &[i32],
) -> Result<String, String> {
    output_of(read_command(git, dir, args), ok_codes)
}

pub(crate) fn run_git(git: &Path, dir: &Path, args: &[&str]) -> Result<String, String> {
    run_git_with(git, dir, args, &[0])
}

/// Runs git and reads at most `MAX_DIFF_BYTES` of its output; the flag says
/// whether there was more, in which case git is stopped rather than drained.
fn run_git_bounded(
    git: &Path,
    dir: &Path,
    args: &[&str],
    ok_codes: &[i32],
) -> Result<(String, bool), String> {
    let mut child = read_command(git, dir, args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run git: {e}"))?;
    // stderr is read on its own thread, so a chatty git cannot block on it.
    let stderr = child.stderr.take().map(|mut pipe| {
        thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            text
        })
    });
    let mut output = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        stdout
            .take(MAX_DIFF_BYTES as u64 + 1)
            .read_to_end(&mut output)
            .map_err(|e| format!("Could not read git's output: {e}"))?;
    }
    let is_cut = output.len() > MAX_DIFF_BYTES;
    if is_cut {
        output.truncate(MAX_DIFF_BYTES);
        // Stopping git closes its pipes; failing to is no worse than waiting.
        let _ = child.kill();
    }
    let status = child
        .wait()
        .map_err(|e| format!("Could not run git: {e}"))?;
    let errors = stderr
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    if !is_cut && !status.code().is_some_and(|code| ok_codes.contains(&code)) {
        return Err(errors.trim().to_string());
    }
    Ok((String::from_utf8_lossy(&output).into_owned(), is_cut))
}

/// The root of the repository `dir` is in.
pub(crate) fn toplevel_of(git: &Path, dir: &Path) -> Result<PathBuf, String> {
    run_git(git, dir, &["rev-parse", "--show-toplevel"])
        .map(|out| PathBuf::from(out.trim()))
        .map_err(|_| format!("{} is not a git repository", dir.display()))
}

/// What a porcelain status code says about a file: one letter for the index, one for the working
/// tree. `git add -N` puts a new or moved file's letter in the second.
fn kind_of(code: &str) -> ChangeKind {
    match code {
        "??" => ChangeKind::Untracked,
        "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU" => ChangeKind::Conflicted,
        _ if code.contains('R') => ChangeKind::Renamed,
        _ if code.contains('D') => ChangeKind::Deleted,
        _ if code.contains(['A', 'C']) => ChangeKind::Added,
        _ => ChangeKind::Modified,
    }
}

/// Parses `git status --porcelain=v1 -z`: `XY path\0`, and for a rename or a copy
/// `XY new\0old\0`.
fn parse_status(output: &str) -> Vec<FileChange> {
    let mut changes = Vec::new();
    // Empty pieces only come from the trailing separator; a short old path is kept.
    let mut entries = output.split('\0').filter(|entry| !entry.is_empty());
    while let Some(entry) = entries.next() {
        if entry.len() <= 3 || !entry.is_char_boundary(3) {
            continue;
        }
        let (code, path) = entry.split_at(3);
        let kind = kind_of(&code[..2]);
        let source = code.contains(['R', 'C']).then(|| entries.next()).flatten();
        // A copy's source did not change, so only a rename names its old path.
        let old_path = source
            .filter(|_| matches!(kind, ChangeKind::Renamed))
            .map(str::to_string);
        changes.push(FileChange {
            path: path.to_string(),
            old_path,
            kind,
        });
    }
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    changes
}

pub(crate) fn changes_at(git: &Path, toplevel: &Path) -> Result<Vec<FileChange>, String> {
    let output = run_git(
        git,
        toplevel,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    Ok(parse_status(&output))
}

/// Every uncommitted change in the repository `dir` is in, untracked files
/// one by one rather than as whole folders.
pub fn list_changes(git: &Path, dir: &Path) -> Result<Vec<FileChange>, String> {
    changes_at(git, &toplevel_of(git, dir)?)
}

/// What the working tree is compared with: the last commit, or an empty tree
/// in a repository that has none yet.
pub(crate) fn diff_base(git: &Path, toplevel: &Path) -> Result<String, String> {
    if run_git(git, toplevel, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok() {
        return Ok("HEAD".to_string());
    }
    run_git(git, toplevel, &["hash-object", "-t", "tree", "/dev/null"])
        .map(|hash| hash.trim().to_string())
}

/// Where `path` points when it is a symbolic link, without following it.
fn link_target(toplevel: &Path, path: &str) -> Option<String> {
    let full = toplevel.join(path);
    let is_link = full.symlink_metadata().ok()?.file_type().is_symlink();
    is_link
        .then(|| full.read_link().ok())
        .flatten()
        .map(|t| t.to_string_lossy().into_owned())
}

/// True when `path` resolves to a place inside `toplevel`, links followed.
pub(crate) fn resolves_inside(toplevel: &Path, path: &str) -> bool {
    let (Ok(root), Ok(target)) = (toplevel.canonicalize(), toplevel.join(path).canonicalize())
    else {
        return false;
    };
    target.starts_with(root)
}

/// A changed file's unified diff against `target`; a new file shows whole,
/// a new link where it points. Only a file git reports as changed is
/// shown, and a new file's contents only when it resolves inside the
/// repository, so nothing outside can be read.
pub fn file_diff(git: &Path, dir: &Path, path: &str, target: DiffTarget) -> Result<String, String> {
    let toplevel = toplevel_of(git, dir)?;
    let base = base_commit(git, &toplevel, target)?;
    let changes = changes_for(git, &toplevel, target, &base)?;
    diff_of_change(git, &toplevel, path, &base, changes)
}

/// A changed file's unified diff since `commit`, committed or not, on the same
/// rules as [`file_diff`].
pub fn file_diff_since(git: &Path, dir: &Path, path: &str, commit: &str) -> Result<String, String> {
    let toplevel = toplevel_of(git, dir)?;
    checked_commit(git, &toplevel, commit)?;
    let changes = changes_since(git, &toplevel, commit)?;
    diff_of_change(git, &toplevel, path, commit, changes)
}

/// The diff of `path` against `base`, when `changes` lists it.
fn diff_of_change(
    git: &Path,
    toplevel: &Path,
    path: &str,
    base: &str,
    changes: Vec<FileChange>,
) -> Result<String, String> {
    let change = changes
        .into_iter()
        .find(|change| change.path == path)
        .ok_or_else(|| format!("{path} is not a changed file in this repository"))?;
    let (diff, is_cut) = match change.kind {
        ChangeKind::Untracked if change.path.ends_with('/') => {
            return Err(format!(
                "{path} is another git repository, so its files are not shown here"
            ));
        }
        ChangeKind::Untracked => {
            // A new link shows where it points, as git stores it; its target,
            // which may be missing or outside the repository, is never opened.
            if let Some(target) = link_target(toplevel, &change.path) {
                return Ok(format!("@@ -0,0 +1 @@\n+{target}\n\\ Symbolic link: where it points, not what is there\n"));
            }
            if !resolves_inside(toplevel, &change.path) {
                return Err(format!(
                    "{path} points outside the repository, so it is not shown"
                ));
            }
            // `--no-index` exits with 1 when the files differ, which they always do here.
            run_git_bounded(
                git,
                toplevel,
                &[
                    "diff",
                    "--no-color",
                    "--no-index",
                    "--",
                    "/dev/null",
                    &change.path,
                ],
                &[0, 1],
            )?
        }
        _ => {
            let mut args = vec!["diff", "--no-color", "-M", base, "--"];
            if let Some(old) = &change.old_path {
                args.push(old);
            }
            args.push(&change.path);
            run_git_bounded(git, toplevel, &args, &[0])?
        }
    };
    Ok(bounded(diff, is_cut))
}

/// The changed files against `target`, whose commit is `base`, by path only.
fn changes_for(
    git: &Path,
    toplevel: &Path,
    target: DiffTarget,
    base: &str,
) -> Result<Vec<FileChange>, String> {
    match target {
        DiffTarget::Head => changes_at(git, toplevel),
        DiffTarget::Base => changes_since(git, toplevel, base),
    }
}

/// Cuts a diff to `MAX_DIFF_CHARS`, on a character boundary, and says so.
fn bounded(diff: String, is_cut: bool) -> String {
    if !is_cut && diff.chars().count() <= MAX_DIFF_CHARS {
        return diff;
    }
    let kept: String = diff.chars().take(MAX_DIFF_CHARS).collect();
    format!("{kept}\n… diff cut: it is longer than {MAX_DIFF_CHARS} characters\n")
}

/// True for a plain relative path inside the repository.
pub(crate) fn is_inside(path: &str) -> bool {
    let path = Path::new(path);
    !path.as_os_str().is_empty() && path.components().all(|c| matches!(c, Component::Normal(_)))
}

/// What to do about a merge, rebase or cherry-pick that stopped half-way through a commit in
/// `toplevel`, which a commit of chosen files alone would not finish; `None` when none did.
fn unfinished_operation(toplevel: &Path, changes: &[FileChange]) -> Option<&'static str> {
    let git_dir = git_dir_of(toplevel)?;
    let has = |name: &str| git_dir.join(name).exists();
    // A rebase also stops between two commits: to edit one, at a `break` or after a failed command.
    // git keeps `stopped-sha` for a commit it could not apply, with `amend` for one it only stopped at.
    let is_mid_commit = has("CHERRY_PICK_HEAD")
        || has("MERGE_HEAD")
        || (has("rebase-merge/stopped-sha") && !has("rebase-merge/amend"))
        || changes
            .iter()
            .any(|c| matches!(c.kind, ChangeKind::Conflicted));
    // The apply backend stops on conflicts only. `git am` keeps its state in `rebase-apply` too,
    // marked with `applying`.
    let is_rebasing = (has("rebase-merge") && is_mid_commit)
        || (has("rebase-apply") && !has("rebase-apply/applying"));
    if is_rebasing {
        Some("A rebase is under way. Resolve its conflicts and run git rebase --continue in a terminal, or undo it with git rebase --abort.")
    } else if has("MERGE_HEAD") {
        Some("A merge is under way. Resolve its conflicts and run git commit in a terminal, or undo it with git merge --abort.")
    } else if has("CHERRY_PICK_HEAD") {
        Some("A cherry-pick is under way. Resolve its conflicts and run git cherry-pick --continue in a terminal, or undo it with git cherry-pick --abort.")
    } else {
        None
    }
}

/// True for a folder in `toplevel` that is the checkout of another repository, such as a submodule.
fn is_other_repository(toplevel: &Path, path: &str) -> bool {
    toplevel.join(path).join(".git").exists()
}

/// True for a submodule that differs from the last commit only by what is uncommitted inside it,
/// which this repository cannot commit.
fn is_changed_only_inside(git: &Path, toplevel: &Path, path: &str) -> bool {
    is_other_repository(toplevel, path)
        && run_git(
            git,
            toplevel,
            &[
                "diff",
                "--quiet",
                "--ignore-submodules=dirty",
                "HEAD",
                "--",
                path,
            ],
        )
        .is_ok()
}

/// One of `files` that git was told to forget (`git rm --cached`) while it stays in the folder, where
/// only an ignore rule hides it. `git commit` takes a chosen path from the folder, so it would add
/// the file again. One listed as untracked too was chosen as it is now.
fn forgotten_but_present(
    git: &Path,
    toplevel: &Path,
    files: &[String],
    changes: &[FileChange],
) -> Result<Option<String>, String> {
    let chosen: HashSet<&str> = files.iter().map(String::as_str).collect();
    let untracked: HashSet<&str> = changes
        .iter()
        .filter(|c| matches!(c.kind, ChangeKind::Untracked))
        .map(|c| c.path.as_str())
        .collect();
    let removed: HashSet<&str> = changes
        .iter()
        .filter_map(|c| match c.kind {
            ChangeKind::Deleted => Some(c.path.as_str()),
            _ => c.old_path.as_deref(),
        })
        .filter(|path| chosen.contains(path) && !untracked.contains(path))
        .collect();
    if removed.is_empty() {
        return Ok(None);
    }
    let mut args = vec!["ls-files", "-z", "--others", "--"];
    args.extend(&removed);
    let present = run_git(git, toplevel, &args)?;
    // A repository inside this one is listed as a folder.
    Ok(present
        .split('\0')
        .map(|path| path.trim_end_matches('/'))
        .find(|path| removed.contains(path))
        .map(str::to_string))
}

/// Commits `files` (paths from `list_changes`, a rename's old path included)
/// with `message`, leaving every other change uncommitted; returns the new
/// commit's short hash.
pub fn commit_files(
    git: &Path,
    dir: &Path,
    files: &[String],
    message: &str,
) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message first".to_string());
    }
    if files.is_empty() {
        return Err("No files are chosen to commit".to_string());
    }
    let toplevel = toplevel_of(git, dir)?;
    let changes = changes_at(git, &toplevel)?;
    // Before anything is staged: `git add` would mark a conflict as resolved.
    if let Some(unfinished) = unfinished_operation(&toplevel, &changes) {
        return Err(unfinished.to_string());
    }
    // Only files git itself reports as changed can be committed, which also
    // keeps out paths outside the repository and anything git could read as an option.
    let is_changed = |file: &String| {
        changes
            .iter()
            .any(|c| &c.path == file || c.old_path.as_ref() == Some(file))
    };
    if let Some(bad) = files.iter().find(|f| !is_inside(f) || !is_changed(f)) {
        return Err(format!("{bad} is not a changed file in this repository"));
    }

    let chosen = |change: &&FileChange| files.contains(&change.path);
    if let Some(conflict) = changes
        .iter()
        .filter(chosen)
        .find(|c| matches!(c.kind, ChangeKind::Conflicted))
    {
        return Err(format!(
            "{} has a merge conflict. Resolve it and run git add on it in a terminal first.",
            conflict.path
        ));
    }
    // git would record a link to it that nobody else can check out.
    if let Some(nested) = files.iter().find(|f| f.ends_with('/')) {
        return Err(format!(
            "{nested} is another git repository, so it cannot be committed from here"
        ));
    }
    if files
        .iter()
        .all(|file| is_changed_only_inside(git, &toplevel, file))
    {
        return Err(format!(
            "{} is another git repository with changes of its own. Commit them inside it.",
            files.join(", ")
        ));
    }

    if let Some(forgotten) = forgotten_but_present(git, &toplevel, files, &changes)? {
        return Err(format!(
            "{forgotten} is staged as removed but is still in the folder, so a commit from here would add it back. Untick it, or run git commit in a terminal."
        ));
    }

    // The commit takes tracked files as they are, a deletion or a rename's old path included; only
    // a file git does not know yet has to be added first.
    let untracked: Vec<String> = changes
        .iter()
        .filter(chosen)
        .filter(|c| matches!(c.kind, ChangeKind::Untracked))
        .map(|c| literal(&c.path))
        .collect();
    if !untracked.is_empty() {
        let mut add = vec!["add", "--"];
        add.extend(untracked.iter().map(String::as_str));
        change_git(git, &toplevel, &add).map_err(|e| format!("Could not stage the files: {e}"))?;
    }
    let pathspecs: Vec<String> = files.iter().map(|file| literal(file)).collect();
    let mut commit = vec!["commit", "-m", message, "--"];
    commit.extend(pathspecs.iter().map(String::as_str));
    change_git(git, &toplevel, &commit).map_err(|e| format!("Could not commit: {e}"))?;
    run_git(git, &toplevel, &["rev-parse", "--short", "HEAD"]).map(|hash| hash.trim().to_string())
}

/// The uncommitted changes in the repository a session's folder is in.
#[tauri::command(async)]
pub fn session_changes(
    store: State<'_, AppStore>,
    path: String,
) -> Result<Vec<FileChange>, String> {
    ensure_known_workspace(&path, |p| store.is_known_workspace(p))?;
    list_changes(&git_binary(), Path::new(&path))
}

/// One changed file's diff, by its path relative to the repository's root.
#[tauri::command(async)]
pub fn session_file_diff(
    store: State<'_, AppStore>,
    path: String,
    file: String,
    target: Option<DiffTarget>,
    since: Option<String>,
) -> Result<String, String> {
    ensure_known_workspace(&path, |p| store.is_known_workspace(p))?;
    if !is_inside(&file) {
        return Err(format!("{file} is not a file in this repository"));
    }
    // A start commit wins over `target`: the UI's target has no variant for it.
    if let Some(commit) = since {
        return file_diff_since(&git_binary(), Path::new(&path), &file, &commit);
    }
    file_diff(
        &git_binary(),
        Path::new(&path),
        &file,
        target.unwrap_or(DiffTarget::Head),
    )
}

/// Commits the chosen changed files.
#[tauri::command(async)]
pub fn commit_session_changes(
    store: State<'_, AppStore>,
    path: String,
    files: Vec<String>,
    message: String,
) -> Result<String, String> {
    ensure_known_workspace(&path, |p| store.is_known_workspace(p))?;
    commit_files(&git_binary(), Path::new(&path), &files, &message)
}

/// Removes an untracked or newly staged file (or symlink) from `toplevel`, verifying the
/// parent stays inside `toplevel` and never following symlinks or deleting directories.
pub(crate) fn remove_worktree_file(toplevel: &Path, rel_path: &str) -> Result<(), String> {
    if !is_inside(rel_path) {
        return Err(format!("{rel_path} is not a file in this repository"));
    }
    let full = toplevel.join(rel_path);
    let meta = match fs::symlink_metadata(&full) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Could not inspect {rel_path}: {e}")),
        Ok(meta) => meta,
    };
    if meta.file_type().is_dir() {
        return Err(format!("Cannot discard directory {rel_path}"));
    }
    let root = toplevel
        .canonicalize()
        .map_err(|e| format!("Could not resolve repository root: {e}"))?;
    let parent = full
        .parent()
        .ok_or_else(|| format!("{rel_path} is not inside this repository"))?
        .canonicalize()
        .map_err(|e| format!("Could not resolve parent folder for {rel_path}: {e}"))?;
    if !parent.starts_with(&root) {
        return Err(format!("{rel_path} points outside the repository"));
    }
    fs::remove_file(&full).map_err(|e| format!("Could not remove {rel_path}: {e}"))
}

/// Discards uncommitted changes to a single changed file (or deletes an untracked/added file).
pub fn discard_file(git: &Path, dir: &Path, file: &str) -> Result<(), String> {
    if !is_inside(file) || file.ends_with('/') {
        return Err(format!(
            "{file} is not a discardable file in this repository"
        ));
    }
    let toplevel = toplevel_of(git, dir)?;
    let changes = changes_at(git, &toplevel)?;
    let change = changes
        .into_iter()
        .find(|c| c.path == file)
        .ok_or_else(|| format!("{file} is not a changed file in this repository"))?;
    let has_head = run_git(
        git,
        &toplevel,
        &["rev-parse", "--verify", "--quiet", "HEAD"],
    )
    .is_ok();

    match change.kind {
        ChangeKind::Conflicted => Err(format!(
            "{file} has a merge conflict. Resolve it, or undo the merge in a terminal."
        )),
        ChangeKind::Untracked => remove_worktree_file(&toplevel, &change.path),
        ChangeKind::Renamed => {
            if !has_head {
                return Err("Cannot restore a renamed file before the first commit".to_string());
            }
            let old_path = change
                .old_path
                .as_deref()
                .ok_or_else(|| format!("Renamed file {file} is missing its original path"))?;
            discard_rename(git, &toplevel, old_path, &change.path)
        }
        ChangeKind::Added | ChangeKind::Modified | ChangeKind::Deleted => {
            if is_other_repository(&toplevel, file) {
                return Err(format!(
                    "{file} is another git repository. Discard its changes inside it."
                ));
            }
            let committed = format!("HEAD:{file}");
            let is_committed =
                has_head && run_git(git, &toplevel, &["cat-file", "-e", &committed]).is_ok();
            let pathspec = literal(file);
            let unstage: &[&str] = if has_head {
                &["reset", "-q", "HEAD", "--", &pathspec]
            } else {
                &["rm", "--cached", "-f", "--", &pathspec]
            };
            change_git(git, &toplevel, unstage)
                .map_err(|e| format!("Could not unstage {file}: {e}"))?;
            if !is_committed {
                return remove_worktree_file(&toplevel, file);
            }
            change_git(git, &toplevel, &["checkout", "-q", "--", &pathspec])
                .map_err(|e| format!("Could not discard changes to {file}: {e}"))?;
            Ok(())
        }
    }
}

/// Puts a renamed file back at `old_path` with its committed content, and removes `new_path`.
fn discard_rename(
    git: &Path,
    toplevel: &Path,
    old_path: &str,
    new_path: &str,
) -> Result<(), String> {
    if !is_inside(old_path) {
        return Err(format!("{old_path} is not a file in this repository"));
    }
    let (old, new) = (toplevel.join(old_path), toplevel.join(new_path));
    let is_one_file = is_case_only_rename(&old, &new);
    if !is_one_file && old.symlink_metadata().is_ok() {
        return Err(format!(
            "{old_path} is a new file now, and discarding this rename would overwrite it. Commit, move or delete {old_path} first."
        ));
    }
    let (old_spec, new_spec) = (literal(old_path), literal(new_path));
    change_git(
        git,
        toplevel,
        &["reset", "-q", "HEAD", "--", &old_spec, &new_spec],
    )
    .map_err(|e| format!("Could not unstage {new_path}: {e}"))?;
    change_git(git, toplevel, &["checkout", "-q", "--", &old_spec])
        .map_err(|e| format!("Could not restore {old_path}: {e}"))?;
    if is_one_file {
        return fs::rename(&new, &old)
            .map_err(|e| format!("Could not rename {new_path} back to {old_path}: {e}"));
    }
    remove_worktree_file(toplevel, new_path)
}

/// True when both paths name one file that differs only by case, as a Mac volume allows: removing
/// one removes the other.
fn is_case_only_rename(old: &Path, new: &Path) -> bool {
    let (Ok(at_old), Ok(at_new)) = (old.symlink_metadata(), new.symlink_metadata()) else {
        return false;
    };
    (at_old.dev(), at_old.ino()) == (at_new.dev(), at_new.ino())
        && old.to_string_lossy().to_lowercase() == new.to_string_lossy().to_lowercase()
}

/// Discards uncommitted changes to one file (or deletes an untracked/newly-added file).
#[tauri::command(async)]
pub fn discard_session_change(
    store: State<'_, AppStore>,
    path: String,
    file: String,
) -> Result<(), String> {
    ensure_known_workspace(&path, |p| store.is_known_workspace(p))?;
    discard_file(&git_binary(), Path::new(&path), &file)
}
