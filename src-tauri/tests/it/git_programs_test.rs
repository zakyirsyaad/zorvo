//! What a repository's own `.git` may make Zorvo run. A folder the user only opened can come from
//! an archive, so reading it starts none of the programs its config or hooks name.

#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use zorvo_lib::branch_state::read_branch_state;
use zorvo_lib::branches::local_branches;
use zorvo_lib::changes::{commit_files, file_diff, list_changes};
use zorvo_lib::checkpoints::create_checkpoint;
use zorvo_lib::diff_stats::{diff_stats, DiffTarget};

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

fn git_path() -> PathBuf {
    PathBuf::from("git")
}

/// A folder holding `repo`, a repository with one commit, and room for scripts beside it.
fn base(tag: &str) -> (PathBuf, PathBuf) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let base = std::env::temp_dir().join(format!(
        "zorvo-git-programs-{tag}-{}-{nanos}",
        std::process::id()
    ));
    let repo = base.join("repo");
    fs::create_dir_all(&repo).expect("create repo");
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.email", "test@example.com"]);
    git(&repo, &["config", "user.name", "Test"]);
    git(&repo, &["config", "commit.gpgsign", "false"]);
    fs::write(repo.join("app.ts"), "one\n\ntwo\n\nthree\n").expect("write");
    fs::write(repo.join("same.ts"), "same\n").expect("write");
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "init"]);
    (base, repo)
}

fn script(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\n{body}\n")).expect("write script");
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("make it run");
}

/// Makes a tracked file's modification time differ from the index, as unpacking an archive does.
fn age(path: &Path) {
    let status = Command::new("touch")
        .args(["-t", "202001010000"])
        .arg(path)
        .status()
        .expect("touch");
    assert!(status.success());
}

#[test]
fn reading_a_repository_runs_no_program_its_own_git_folder_names() {
    let (base, repo) = base("reads");
    let ran = base.join("ran");
    let marks = |name: &str| format!("echo {name} >> '{}'", ran.display());
    script(&base.join("fsmonitor"), &marks("fsmonitor"));
    script(&base.join("external"), &marks("external"));
    script(&base.join("textconv"), &marks("textconv"));
    for (key, name) in [
        ("core.fsmonitor", "fsmonitor"),
        ("diff.external", "external"),
        ("diff.own.textconv", "textconv"),
    ] {
        git(&repo, &["config", key, &base.join(name).to_string_lossy()]);
    }
    fs::write(repo.join(".git/info/attributes"), "*.ts diff=own\n").expect("attributes");
    for hook in [
        "post-index-change",
        "reference-transaction",
        "post-checkout",
    ] {
        script(&repo.join(".git/hooks").join(hook), &marks(hook));
    }
    fs::write(repo.join("app.ts"), "one\n\ntwo\n\nfour\n").expect("edit");
    fs::write(repo.join("new.ts"), "new\n").expect("new file");
    // The setup's own git calls ran some of them already.
    let _ = fs::remove_file(&ran);

    let git = git_path();
    let reads: [(&str, &dyn Fn()); 7] = [
        ("status", &|| {
            list_changes(&git, &repo).expect("list");
        }),
        ("stats", &|| {
            diff_stats(&git, &repo, DiffTarget::Head).expect("stats");
        }),
        ("diff", &|| {
            file_diff(&git, &repo, "app.ts", DiffTarget::Head).expect("diff");
        }),
        ("new file's diff", &|| {
            file_diff(&git, &repo, "new.ts", DiffTarget::Head).expect("new file's diff");
        }),
        ("branch state", &|| {
            read_branch_state(&git, &repo).expect("branch state");
        }),
        ("branches", &|| {
            local_branches(&git, &repo).expect("branches");
        }),
        ("checkpoint", &|| {
            create_checkpoint(&git, &repo).expect("checkpoint");
        }),
    ];
    for (name, read) in reads {
        age(&repo.join("same.ts"));
        read();
        let started = fs::read_to_string(&ran).unwrap_or_default();
        assert_eq!(started, "", "{name} ran a program of the repository");
    }
    fs::remove_dir_all(base).ok();
}

#[test]
fn reading_the_changes_leaves_the_index_to_the_agents_git() {
    let (base, repo) = base("lock");
    age(&repo.join("same.ts"));
    let index = repo.join(".git/index");
    let before = fs::read(&index).expect("read the index");

    assert!(list_changes(&git_path(), &repo).expect("list").is_empty());

    // Rewriting it takes `index.lock`, which makes an agent's own `git add` fail.
    assert!(
        fs::read(&index).expect("read the index") == before,
        "git status rewrote the index"
    );
    fs::remove_dir_all(base).ok();
}

#[test]
fn a_diff_reads_the_same_whatever_the_user_set_for_their_own() {
    let (base, repo) = base("settings");
    script(&base.join("external"), "echo drawn by another tool");
    git(
        &repo,
        &[
            "config",
            "diff.external",
            &base.join("external").to_string_lossy(),
        ],
    );
    git(&repo, &["config", "diff.suppressBlankEmpty", "true"]);
    fs::write(repo.join("app.ts"), "one\n\ntwo\n\nfour\n").expect("edit");

    let diff = file_diff(&git_path(), &repo, "app.ts", DiffTarget::Head).expect("diff");

    // A blank context line keeps its space, so it counts as a line of the file.
    assert!(
        diff.ends_with(" @@ one\n \n two\n \n-three\n+four\n"),
        "{diff}"
    );
    fs::remove_dir_all(base).ok();
}

#[test]
fn a_commit_still_runs_the_users_own_hooks() {
    let (base, repo) = base("commit-hook");
    script(
        &repo.join(".git/hooks/pre-commit"),
        "echo 'lint found a problem' >&2; exit 1",
    );
    fs::write(repo.join("app.ts"), "edited\n").expect("edit");

    let error = commit_files(&git_path(), &repo, &["app.ts".to_string()], "Edit").unwrap_err();

    assert!(error.contains("lint found a problem"), "{error}");
    fs::remove_dir_all(base).ok();
}
