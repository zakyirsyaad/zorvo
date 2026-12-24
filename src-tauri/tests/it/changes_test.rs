use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use zorvo_lib::changes::{
    commit_files, discard_file, file_diff, list_changes, ChangeKind, FileChange,
};
use zorvo_lib::diff_stats::DiffTarget;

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

/// A repository with three committed files.
fn repo(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let repo = std::env::temp_dir().join(format!(
        "zorvo-changes-{tag}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(repo.join("src")).expect("create repo");
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.email", "test@example.com"]);
    git(&repo, &["config", "user.name", "Test"]);
    fs::write(repo.join("src/app.ts"), "one\ntwo\nthree\n").expect("write");
    fs::write(repo.join("old.md"), "moving\n").expect("write");
    fs::write(repo.join("gone.txt"), "bye\n").expect("write");
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "init"]);
    repo
}

fn git_path() -> PathBuf {
    PathBuf::from("git")
}

fn change(path: &str, kind: ChangeKind) -> FileChange {
    FileChange {
        path: path.to_string(),
        old_path: None,
        kind,
    }
}

#[test]
fn lists_every_kind_of_change_sorted_by_path() {
    let repo = repo("list");
    fs::write(repo.join("src/app.ts"), "one\n2\nthree\n").expect("modify");
    fs::remove_file(repo.join("gone.txt")).expect("delete");
    fs::write(repo.join("src/new file.ts"), "new\n").expect("untracked");
    fs::write(repo.join("staged.ts"), "staged\n").expect("added");
    git(&repo, &["add", "staged.ts"]);
    git(&repo, &["mv", "old.md", "new.md"]);

    let changes = list_changes(&git_path(), &repo).expect("list changes");

    assert_eq!(
        changes,
        vec![
            change("gone.txt", ChangeKind::Deleted),
            FileChange {
                path: "new.md".to_string(),
                old_path: Some("old.md".to_string()),
                kind: ChangeKind::Renamed
            },
            change("src/app.ts", ChangeKind::Modified),
            change("src/new file.ts", ChangeKind::Untracked),
            change("staged.ts", ChangeKind::Added),
        ]
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn lists_the_whole_repository_from_a_subfolder_with_root_relative_paths() {
    let repo = repo("subfolder");
    fs::write(repo.join("old.md"), "edited\n").expect("modify");

    let changes = list_changes(&git_path(), &repo.join("src")).expect("list changes");

    assert_eq!(changes, vec![change("old.md", ChangeKind::Modified)]);
    fs::remove_dir_all(repo).ok();
}

#[test]
fn diffs_a_changed_file_against_the_last_commit_and_shows_a_new_one_whole() {
    let repo = repo("diff");
    fs::write(repo.join("src/app.ts"), "one\n2\nthree\n").expect("modify");
    fs::write(repo.join("notes.md"), "hello\nworld\n").expect("untracked");

    let modified = file_diff(&git_path(), &repo, "src/app.ts", DiffTarget::Head).expect("diff");
    let untracked = file_diff(&git_path(), &repo, "notes.md", DiffTarget::Head).expect("diff");

    assert!(modified.contains("-two\n+2\n"), "{modified}");
    assert!(untracked.contains("+hello\n+world\n"), "{untracked}");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn commits_only_the_chosen_files() {
    let repo = repo("commit");
    fs::write(repo.join("src/app.ts"), "changed\n").expect("modify");
    fs::write(repo.join("notes.md"), "new\n").expect("untracked");
    fs::remove_file(repo.join("gone.txt")).expect("delete");

    let hash = commit_files(
        &git_path(),
        &repo,
        &["notes.md".to_string(), "gone.txt".to_string()],
        "Add notes",
    )
    .expect("commit");

    assert_eq!(git(&repo, &["log", "-1", "--format=%s"]), "Add notes");
    assert_eq!(git(&repo, &["rev-parse", "--short", "HEAD"]), hash);
    let left = list_changes(&git_path(), &repo).expect("list changes");
    assert_eq!(
        left,
        vec![change("src/app.ts", ChangeKind::Modified)],
        "the unchosen file stays uncommitted"
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_paths_outside_the_repository_and_an_empty_message() {
    let repo = repo("refuse");
    fs::write(repo.join("src/app.ts"), "changed\n").expect("modify");

    let outside =
        commit_files(&git_path(), &repo, &["../escape.txt".to_string()], "x").unwrap_err();
    let absolute = commit_files(&git_path(), &repo, &["/etc/hosts".to_string()], "x").unwrap_err();
    let option = commit_files(&git_path(), &repo, &["--all".to_string()], "x").unwrap_err();
    let empty = commit_files(&git_path(), &repo, &["src/app.ts".to_string()], "  ").unwrap_err();
    let none = commit_files(&git_path(), &repo, &[], "Message").unwrap_err();

    assert!(outside.contains("not a changed file"), "{outside}");
    assert!(absolute.contains("not a changed file"), "{absolute}");
    assert!(option.contains("not a changed file"), "{option}");
    assert!(empty.contains("message"), "{empty}");
    assert!(none.contains("No files"), "{none}");
    assert_eq!(
        git(&repo, &["rev-list", "--count", "HEAD"]),
        "1",
        "nothing was committed"
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn keeps_a_rename_from_a_very_short_name() {
    let repo = repo("short");
    fs::write(repo.join("a.c"), "x\n").expect("write");
    git(&repo, &["add", "a.c"]);
    git(&repo, &["commit", "-q", "-m", "short"]);
    git(&repo, &["mv", "a.c", "main.c"]);

    let changes = list_changes(&git_path(), &repo).expect("list changes");

    assert_eq!(
        changes,
        vec![FileChange {
            path: "main.c".to_string(),
            old_path: Some("a.c".to_string()),
            kind: ChangeKind::Renamed
        }]
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn commits_a_file_named_like_a_pattern_and_nothing_it_would_match() {
    let repo = repo("literal");
    fs::write(repo.join("*.txt"), "star\n").expect("write");
    fs::write(repo.join("other.txt"), "other\n").expect("write");

    commit_files(
        &git_path(),
        &repo,
        &["*.txt".to_string()],
        "Add the star file",
    )
    .expect("commit");

    let left = list_changes(&git_path(), &repo).expect("list changes");
    assert_eq!(
        left,
        vec![change("other.txt", ChangeKind::Untracked)],
        "the unchosen .txt file stays out"
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn commits_a_staged_rename() {
    let repo = repo("rename-commit");
    git(&repo, &["mv", "old.md", "new.md"]);

    commit_files(
        &git_path(),
        &repo,
        &["new.md".to_string(), "old.md".to_string()],
        "Rename the notes",
    )
    .expect("commit");

    assert_eq!(
        list_changes(&git_path(), &repo).expect("list changes"),
        vec![]
    );
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%s"]),
        "Rename the notes"
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_show_a_file_outside_the_repository_through_a_link() {
    let repo = repo("link");
    let outside = repo.with_extension("outside");
    fs::create_dir_all(&outside).expect("create outside folder");
    fs::write(outside.join("secret.txt"), "top secret\n").expect("write secret");
    std::os::unix::fs::symlink(&outside, repo.join("linked-dir")).expect("link a folder");
    std::os::unix::fs::symlink(outside.join("secret.txt"), repo.join("linked-file"))
        .expect("link a file");

    let through_folder = file_diff(
        &git_path(),
        &repo,
        "linked-dir/secret.txt",
        DiffTarget::Head,
    );
    let through_file = file_diff(&git_path(), &repo, "linked-file", DiffTarget::Head);

    assert!(through_folder.is_err(), "{through_folder:?}");
    assert!(
        !format!("{through_file:?}").contains("top secret"),
        "{through_file:?}"
    );
    fs::remove_dir_all(repo).ok();
    fs::remove_dir_all(outside).ok();
}

#[test]
fn diffs_a_staged_file_before_the_first_commit() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let repo = std::env::temp_dir().join(format!(
        "zorvo-changes-fresh-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&repo).expect("create repo");
    git(&repo, &["init", "-q", "-b", "main"]);
    fs::write(repo.join("first.md"), "hello\n").expect("write");
    git(&repo, &["add", "first.md"]);

    let diff = file_diff(&git_path(), &repo, "first.md", DiffTarget::Head).expect("diff");

    assert!(diff.contains("+hello"), "{diff}");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn cuts_a_huge_diff_without_reading_it_all() {
    let repo = repo("huge");
    let line = "x".repeat(99) + "\n";
    fs::write(repo.join("big.txt"), line.repeat(50_000)).expect("write a 5 MB file");

    let diff = file_diff(&git_path(), &repo, "big.txt", DiffTarget::Head).expect("diff");

    assert!(
        diff.chars().count() < 210_000,
        "{} characters",
        diff.chars().count()
    );
    assert!(diff.contains("diff cut"), "the cut is said");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn shows_where_a_new_link_points_even_when_nothing_is_there() {
    let repo = repo("dangling");
    std::os::unix::fs::symlink("missing/target.md", repo.join("dangling"))
        .expect("make a dangling link");

    let diff = file_diff(&git_path(), &repo, "dangling", DiffTarget::Head).expect("diff");

    assert!(diff.contains("+missing/target.md"), "{diff}");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn diffs_against_the_merge_base_for_the_base_target() {
    let repo = repo("base-diff");
    git(&repo, &["checkout", "-q", "-b", "feat"]);
    fs::write(repo.join("src/app.ts"), "one\nTWO\nthree\n").expect("modify");
    git(&repo, &["commit", "-q", "-am", "feature"]);

    let against_base = file_diff(&git_path(), &repo, "src/app.ts", DiffTarget::Base).expect("diff");
    let against_head = file_diff(&git_path(), &repo, "src/app.ts", DiffTarget::Head);

    assert!(against_base.contains("+TWO"), "{against_base}");
    assert!(against_head
        .expect_err("not changed against head")
        .contains("is not a changed file"));
}

#[test]
fn base_target_shows_branch_and_untracked_files_and_refuses_unchanged_ones() {
    let repo = repo("base-members");
    git(&repo, &["checkout", "-q", "-b", "feat"]);
    git(&repo, &["mv", "old.md", "new.md"]);
    git(&repo, &["commit", "-q", "-m", "rename"]);
    fs::write(repo.join("fresh.txt"), "hello\n").expect("write");

    let renamed = file_diff(&git_path(), &repo, "new.md", DiffTarget::Base).expect("rename diff");
    let untracked =
        file_diff(&git_path(), &repo, "fresh.txt", DiffTarget::Base).expect("untracked diff");
    let unchanged = file_diff(&git_path(), &repo, "src/app.ts", DiffTarget::Base);
    let missing = file_diff(&git_path(), &repo, "nowhere.txt", DiffTarget::Base);

    assert!(renamed.contains("rename from old.md"), "{renamed}");
    assert!(untracked.contains("+hello"), "{untracked}");
    assert!(unchanged
        .expect_err("unchanged against base")
        .contains("is not a changed file"));
    assert!(missing
        .expect_err("not in the repository")
        .contains("is not a changed file"));
    fs::remove_dir_all(repo).ok();
}

#[test]
fn discards_modified_and_staged_file_without_touching_other_changes() {
    let repo = repo("discard-modified");
    fs::write(repo.join("src/app.ts"), "edited\n").expect("modify");
    git(&repo, &["add", "src/app.ts"]);
    fs::write(repo.join("src/app.ts"), "edited twice\n").expect("modify unstaged");
    fs::write(repo.join("old.md"), "keep this change\n").expect("modify other");

    discard_file(&git_path(), &repo, "src/app.ts").expect("discard modified");

    assert_eq!(
        fs::read_to_string(repo.join("src/app.ts")).expect("read restored"),
        "one\ntwo\nthree\n"
    );
    assert_eq!(
        fs::read_to_string(repo.join("old.md")).expect("read untouched"),
        "keep this change\n"
    );
    let left = list_changes(&git_path(), &repo).expect("list changes");
    assert_eq!(left, vec![change("old.md", ChangeKind::Modified)]);
    fs::remove_dir_all(repo).ok();
}

#[test]
fn discards_deleted_file_from_head() {
    let repo = repo("discard-deleted");
    fs::remove_file(repo.join("gone.txt")).expect("delete");
    git(&repo, &["rm", "-q", "gone.txt"]);

    discard_file(&git_path(), &repo, "gone.txt").expect("discard deleted");

    assert_eq!(
        fs::read_to_string(repo.join("gone.txt")).expect("read restored"),
        "bye\n"
    );
    assert!(list_changes(&git_path(), &repo)
        .expect("list changes")
        .is_empty());
    fs::remove_dir_all(repo).ok();
}

#[test]
fn discards_untracked_file_and_unlinks_external_symlink_without_touching_target() {
    let repo = repo("discard-untracked");
    let outside = repo
        .parent()
        .expect("temp dir")
        .join(format!("zorvo-outside-{}.txt", std::process::id()));
    fs::write(&outside, "secret\n").expect("write outside");
    std::os::unix::fs::symlink(&outside, repo.join("link.txt")).expect("symlink");
    fs::write(repo.join("temp.txt"), "scratch\n").expect("untracked");

    discard_file(&git_path(), &repo, "temp.txt").expect("discard untracked");
    discard_file(&git_path(), &repo, "link.txt").expect("discard symlink");

    assert!(!repo.join("temp.txt").exists());
    assert!(fs::symlink_metadata(repo.join("link.txt")).is_err());
    assert_eq!(
        fs::read_to_string(&outside).expect("outside preserved"),
        "secret\n"
    );
    fs::remove_file(outside).ok();
    fs::remove_dir_all(repo).ok();
}

#[test]
fn discards_added_file_with_head_and_on_unborn_repo() {
    let repo = repo("discard-added");
    fs::write(repo.join("staged.ts"), "hello\n").expect("write");
    git(&repo, &["add", "staged.ts"]);

    discard_file(&git_path(), &repo, "staged.ts").expect("discard staged");

    assert!(!repo.join("staged.ts").exists());
    assert!(list_changes(&git_path(), &repo)
        .expect("list changes")
        .is_empty());
    fs::remove_dir_all(repo).ok();

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let unborn = std::env::temp_dir().join(format!("zorvo-unborn-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&unborn).expect("create unborn");
    git(&unborn, &["init", "-q", "-b", "main"]);
    fs::write(unborn.join("first.ts"), "init\n").expect("write first");
    git(&unborn, &["add", "first.ts"]);

    discard_file(&git_path(), &unborn, "first.ts").expect("discard added before first commit");

    assert!(!unborn.join("first.ts").exists());
    assert!(list_changes(&git_path(), &unborn)
        .expect("list changes")
        .is_empty());
    fs::remove_dir_all(unborn).ok();
}

#[test]
fn discards_renamed_file_and_restores_original_path() {
    let repo = repo("discard-renamed");
    git(&repo, &["mv", "old.md", "new.md"]);
    fs::write(repo.join("new.md"), "moving and edited\n").expect("edit renamed");

    discard_file(&git_path(), &repo, "new.md").expect("discard rename");

    assert!(!repo.join("new.md").exists());
    assert_eq!(
        fs::read_to_string(repo.join("old.md")).expect("read old.md"),
        "moving\n"
    );
    assert!(list_changes(&git_path(), &repo)
        .expect("list changes")
        .is_empty());
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_invalid_or_unchanged_paths_on_discard() {
    let repo = repo("discard-invalid");

    assert!(discard_file(&git_path(), &repo, "../escape.txt").is_err());
    assert!(discard_file(&git_path(), &repo, "/etc/hosts").is_err());
    assert!(discard_file(&git_path(), &repo, "--all").is_err());
    assert!(discard_file(&git_path(), &repo, "src/app.ts")
        .unwrap_err()
        .contains("is not a changed file"));

    fs::remove_dir_all(repo).ok();
}

/// Two branches that changed `src/app.ts` in different ways, with a merge of one into the other
/// stopped on the conflict.
fn repo_with_a_conflict(tag: &str) -> PathBuf {
    let repo = repo(tag);
    git(&repo, &["switch", "-q", "-c", "other"]);
    fs::write(repo.join("src/app.ts"), "theirs\n").expect("write theirs");
    git(&repo, &["commit", "-q", "-am", "theirs"]);
    git(&repo, &["switch", "-q", "main"]);
    fs::write(repo.join("src/app.ts"), "ours\n").expect("write ours");
    git(&repo, &["commit", "-q", "-am", "ours"]);
    stops(&repo, &["merge", "other"]);
    repo
}

/// Runs a git command that is meant to stop half-way.
fn stops(dir: &Path, args: &[&str]) {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .expect("run git");
    assert!(!output.status.success(), "git {args:?} did not stop");
}

fn status(repo: &Path) -> String {
    git(repo, &["status", "--porcelain=v1"])
}

#[test]
fn commits_a_deletion_that_is_already_staged_with_the_other_files() {
    let repo = repo("staged-deletion");
    git(&repo, &["rm", "-q", "gone.txt"]);
    fs::write(repo.join("src/app.ts"), "edited\n").expect("edit");

    commit_files(
        &git_path(),
        &repo,
        &["gone.txt".to_string(), "src/app.ts".to_string()],
        "Remove it",
    )
    .expect("commit");

    assert_eq!(status(&repo), "");
    assert_eq!(
        git(&repo, &["show", "--name-status", "--format=", "HEAD"]),
        "D\tgone.txt\nM\tsrc/app.ts"
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn lists_a_file_git_could_not_merge_as_a_conflict() {
    let repo = repo_with_a_conflict("conflict-kind");

    assert_eq!(
        list_changes(&git_path(), &repo).expect("list changes"),
        vec![change("src/app.ts", ChangeKind::Conflicted)]
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_commit_during_a_merge_and_leaves_the_conflict_as_it_was() {
    let repo = repo_with_a_conflict("conflict-commit");
    fs::write(repo.join("gone.txt"), "edited\n").expect("edit");

    for file in ["src/app.ts", "gone.txt"] {
        let error = commit_files(&git_path(), &repo, &[file.to_string()], "Merge").unwrap_err();
        assert!(error.contains("merge"), "{error}");
        assert!(error.contains("git merge --abort"), "{error}");
    }

    // Staging it would tell git the markers are the resolution.
    assert!(status(&repo).contains("UU src/app.ts"), "{}", status(&repo));

    // Resolved, git still takes no commit of chosen files alone: it says how to finish instead.
    fs::write(repo.join("src/app.ts"), "both\n").expect("resolve");
    git(&repo, &["add", "src/app.ts"]);
    let error = commit_files(&git_path(), &repo, &["src/app.ts".to_string()], "Merge").unwrap_err();
    assert!(error.contains("git commit"), "{error}");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_commit_during_a_cherry_pick_or_a_rebase() {
    for (tag, args, finish) in [
        (
            "cherry",
            ["cherry-pick", "other"],
            "git cherry-pick --abort",
        ),
        ("rebase", ["rebase", "other"], "git rebase --abort"),
    ] {
        let repo = repo_with_a_conflict(tag);
        git(&repo, &["merge", "--abort"]);
        stops(&repo, &args);
        fs::write(repo.join("gone.txt"), "edited\n").expect("edit");
        let before = status(&repo);

        let error = commit_files(&git_path(), &repo, &["gone.txt".to_string()], "x").unwrap_err();

        assert!(error.contains(finish), "{error}");
        assert_eq!(status(&repo), before);
        fs::remove_dir_all(repo).ok();
    }
}

#[test]
fn refuses_to_discard_a_file_both_sides_of_a_merge_added() {
    let repo = repo("conflict-discard");
    git(&repo, &["switch", "-q", "-c", "other"]);
    fs::write(repo.join("config.json"), "theirs\n").expect("write theirs");
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "theirs"]);
    git(&repo, &["switch", "-q", "main"]);
    fs::write(repo.join("config.json"), "ours\n").expect("write ours");
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "ours"]);
    stops(&repo, &["merge", "other"]);
    let resolving = "half resolved\n";
    fs::write(repo.join("config.json"), resolving).expect("resolve");

    let error = discard_file(&git_path(), &repo, "config.json").unwrap_err();

    assert!(error.contains("conflict"), "{error}");
    assert_eq!(
        fs::read_to_string(repo.join("config.json")).expect("still there"),
        resolving
    );
    assert_eq!(status(&repo), "AA config.json");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_discard_a_rename_over_a_new_file_at_the_old_path() {
    let repo = repo("discard-rename-taken");
    git(&repo, &["mv", "old.md", "new.md"]);
    fs::write(repo.join("old.md"), "written since\n").expect("new file at the old path");
    let before = status(&repo);

    let error = discard_file(&git_path(), &repo, "new.md").unwrap_err();

    assert!(error.contains("old.md"), "{error}");
    assert_eq!(
        fs::read_to_string(repo.join("old.md")).expect("read"),
        "written since\n"
    );
    assert!(repo.join("new.md").exists());
    assert_eq!(status(&repo), before);
    fs::remove_dir_all(repo).ok();
}

#[test]
fn discarding_a_case_only_rename_keeps_the_file() {
    let repo = repo("discard-case");
    if !repo.join("OLD.MD").exists() {
        // A case-sensitive volume has two files here, as any rename does.
        fs::remove_dir_all(repo).ok();
        return;
    }
    git(&repo, &["mv", "old.md", "Old.md"]);

    discard_file(&git_path(), &repo, "Old.md").expect("discard");

    let names: Vec<String> = fs::read_dir(&repo)
        .expect("list folder")
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| name.eq_ignore_ascii_case("old.md"))
        .collect();
    assert_eq!(names, ["old.md"]);
    assert_eq!(status(&repo), "");
    fs::remove_dir_all(repo).ok();
}

/// A repository inside `repo`, with one commit.
fn nested_repository(repo: &Path, name: &str) -> PathBuf {
    let nested = repo.join(name);
    fs::create_dir_all(&nested).expect("create nested");
    git(&nested, &["init", "-q", "-b", "main"]);
    git(&nested, &["config", "user.email", "test@example.com"]);
    git(&nested, &["config", "user.name", "Test"]);
    fs::write(nested.join("lib.ts"), "lib\n").expect("write nested");
    git(&nested, &["add", "."]);
    git(&nested, &["commit", "-q", "-m", "lib"]);
    nested
}

#[test]
fn refuses_to_commit_or_show_a_repository_inside_this_one() {
    let repo = repo("nested-commit");
    nested_repository(&repo, "vendor");
    fs::write(repo.join("src/app.ts"), "edited\n").expect("edit");

    let error = commit_files(
        &git_path(),
        &repo,
        &["src/app.ts".to_string(), "vendor/".to_string()],
        "x",
    )
    .unwrap_err();
    assert!(error.contains("another git repository"), "{error}");
    assert_eq!(status(&repo), "M src/app.ts\n?? vendor/");

    let error = file_diff(&git_path(), &repo, "vendor/", DiffTarget::Head).unwrap_err();
    assert!(error.contains("another git repository"), "{error}");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn says_a_submodules_own_changes_are_committed_inside_it() {
    let repo = repo("submodule");
    let nested = nested_repository(&repo, "vendor");
    git(&repo, &["add", "vendor"]);
    git(&repo, &["commit", "-q", "-m", "submodule"]);
    fs::write(nested.join("lib.ts"), "edited\n").expect("edit inside");

    let error = commit_files(&git_path(), &repo, &["vendor".to_string()], "x").unwrap_err();
    assert!(error.contains("vendor"), "{error}");
    assert!(error.contains("Commit them inside it"), "{error}");

    // Discarding it from here would do nothing, so it says where to.
    let error = discard_file(&git_path(), &repo, "vendor").unwrap_err();
    assert!(error.contains("another git repository"), "{error}");
    assert_eq!(
        fs::read_to_string(nested.join("lib.ts")).expect("read"),
        "edited\n"
    );
    fs::remove_dir_all(repo).ok();
}

#[test]
fn shows_gits_words_when_it_explains_a_failed_commit_on_its_output() {
    let repo = repo("words");
    fs::write(repo.join("staged.txt"), "x\n").expect("write");
    git(&repo, &["add", "staged.txt"]);
    fs::remove_file(repo.join("staged.txt")).expect("remove");

    // Staged as new and gone from disk: there is nothing left to commit.
    let error = commit_files(&git_path(), &repo, &["staged.txt".to_string()], "x").unwrap_err();

    assert!(error.contains("nothing to commit"), "{error}");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn reads_a_moved_file_marked_with_intent_to_add_as_one_rename() {
    let repo = repo("intent");
    fs::rename(repo.join("old.md"), repo.join("new.md")).expect("move");
    git(&repo, &["add", "-N", "new.md"]);

    assert_eq!(
        list_changes(&git_path(), &repo).expect("list changes"),
        vec![FileChange {
            path: "new.md".to_string(),
            old_path: Some("old.md".to_string()),
            kind: ChangeKind::Renamed,
        }]
    );
    commit_files(
        &git_path(),
        &repo,
        &["new.md".to_string(), "old.md".to_string()],
        "Move",
    )
    .expect("commit");
    assert_eq!(status(&repo), "");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn commits_the_rest_when_a_staged_new_file_was_deleted_again() {
    let repo = repo("staged-gone");
    fs::write(repo.join("brief.txt"), "x\n").expect("write");
    git(&repo, &["add", "brief.txt"]);
    fs::remove_file(repo.join("brief.txt")).expect("remove");
    fs::write(repo.join("src/app.ts"), "edited\n").expect("edit");

    commit_files(
        &git_path(),
        &repo,
        &["brief.txt".to_string(), "src/app.ts".to_string()],
        "Edit",
    )
    .expect("commit");

    assert_eq!(status(&repo), "");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn discards_a_new_file_that_is_only_in_the_index() {
    let repo = repo("discard-index-only");
    fs::write(repo.join("brief.txt"), "x\n").expect("write");
    git(&repo, &["add", "brief.txt"]);
    fs::remove_file(repo.join("brief.txt")).expect("remove");
    fs::write(repo.join("intended.txt"), "x\n").expect("write");
    git(&repo, &["add", "-N", "intended.txt"]);

    discard_file(&git_path(), &repo, "brief.txt").expect("discard a staged file deleted again");
    discard_file(&git_path(), &repo, "intended.txt").expect("discard an intent to add");

    assert_eq!(status(&repo), "");
    assert!(!repo.join("intended.txt").exists());
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_commit_a_file_git_was_told_to_forget_while_it_is_still_in_the_folder() {
    let repo = repo("forgotten");
    git(&repo, &["rm", "-q", "--cached", "gone.txt"]);
    fs::write(repo.join(".gitignore"), "gone.txt\n").expect("ignore");
    fs::write(repo.join("gone.txt"), "a new secret\n").expect("edit");
    let before = status(&repo);

    let error = commit_files(
        &git_path(),
        &repo,
        &[".gitignore".to_string(), "gone.txt".to_string()],
        "Stop tracking it",
    )
    .unwrap_err();

    assert!(error.contains("gone.txt"), "{error}");
    assert!(error.contains("git commit"), "{error}");
    assert_eq!(git(&repo, &["show", "HEAD:gone.txt"]), "bye");
    assert_eq!(status(&repo), before);

    // Left out, it stays staged as removed and the rest is committed.
    commit_files(&git_path(), &repo, &[".gitignore".to_string()], "Ignore it").expect("commit");
    assert_eq!(status(&repo), "D  gone.txt");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_commit_a_forgotten_file_that_git_reads_as_renamed() {
    let repo = repo("forgotten-rename");
    git(&repo, &["rm", "-q", "--cached", "old.md"]);
    fs::write(repo.join(".git/info/exclude"), "old.md\n").expect("ignore");
    fs::copy(repo.join("old.md"), repo.join("example.md")).expect("copy");
    git(&repo, &["add", "example.md"]);
    let before = status(&repo);
    assert_eq!(before, "R  old.md -> example.md");

    let error = commit_files(
        &git_path(),
        &repo,
        &["example.md".to_string(), "old.md".to_string()],
        "x",
    )
    .unwrap_err();

    assert!(error.contains("old.md"), "{error}");
    assert_eq!(status(&repo), before);
    fs::remove_dir_all(repo).ok();
}

#[test]
fn refuses_to_commit_a_submodule_git_was_told_to_forget_while_it_is_still_there() {
    let repo = repo("forgotten-submodule");
    nested_repository(&repo, "vendor");
    git(&repo, &["add", "vendor"]);
    git(&repo, &["commit", "-q", "-m", "submodule"]);
    git(&repo, &["rm", "-q", "--cached", "vendor"]);
    let before = status(&repo);

    let error = commit_files(&git_path(), &repo, &["vendor".to_string()], "x").unwrap_err();

    assert!(error.contains("vendor"), "{error}");
    assert_eq!(status(&repo), before);
    fs::remove_dir_all(repo).ok();
}

#[test]
fn commits_a_moved_file_and_the_new_one_written_in_its_place() {
    let repo = repo("moved-and-replaced");
    git(&repo, &["mv", "old.md", "new.md"]);
    fs::write(repo.join("old.md"), "see new.md\n").expect("write in its place");

    commit_files(
        &git_path(),
        &repo,
        &[
            "new.md".to_string(),
            "old.md".to_string(),
            "old.md".to_string(),
        ],
        "Move the notes",
    )
    .expect("commit");

    assert_eq!(status(&repo), "");
    assert_eq!(git(&repo, &["show", "HEAD:old.md"]), "see new.md");
    assert_eq!(git(&repo, &["show", "HEAD:new.md"]), "moving");
    fs::remove_dir_all(repo).ok();
}

#[test]
fn commits_during_a_rebase_that_stopped_between_two_commits() {
    // Each stops after the commit is made: at an `edit`, at a `break`.
    for (tag, script) in [
        ("edit", "s/^pick/edit/"),
        ("break", "s/$/\\nbreak/ if /^pick/"),
    ] {
        let repo = repo(&format!("rebase-{tag}"));
        fs::write(repo.join("src/app.ts"), "edited\n").expect("edit");
        git(&repo, &["commit", "-q", "-am", "second"]);
        let editor = format!("sequence.editor=perl -pi -e '{script}'");
        git(&repo, &["-c", &editor, "rebase", "-q", "-i", "HEAD~1"]);
        assert!(repo.join(".git/rebase-merge").exists(), "{tag} stopped it");
        fs::write(repo.join("gone.txt"), "split off\n").expect("edit");

        commit_files(&git_path(), &repo, &["gone.txt".to_string()], "Split").expect(tag);

        git(&repo, &["rebase", "--continue"]);
        assert_eq!(status(&repo), "");
        assert_eq!(
            git(&repo, &["log", "--format=%s"]),
            "Split\nsecond\ninit",
            "the commit is part of the rebased branch"
        );
        fs::remove_dir_all(repo).ok();
    }
}

#[test]
fn refuses_to_commit_while_a_rebase_waits_for_its_resolved_step() {
    for (tag, backend) in [("rebase-merge", "--merge"), ("rebase-apply", "--apply")] {
        let repo = repo_with_a_conflict(tag);
        git(&repo, &["merge", "--abort"]);
        stops(&repo, &["rebase", backend, "other"]);
        fs::write(repo.join("gone.txt"), "edited\n").expect("edit");

        let error = commit_files(&git_path(), &repo, &["gone.txt".to_string()], "x").unwrap_err();
        assert!(error.contains("git rebase --continue"), "{tag}: {error}");

        // Resolved, the step is still open: a commit from here would take the place of the one the
        // rebase is making, message and author included.
        fs::write(repo.join("src/app.ts"), "both\n").expect("resolve");
        git(&repo, &["add", "src/app.ts"]);
        let error = commit_files(&git_path(), &repo, &["src/app.ts".to_string()], "x").unwrap_err();
        assert!(error.contains("git rebase --continue"), "{tag}: {error}");
        fs::remove_dir_all(repo).ok();
    }
}
