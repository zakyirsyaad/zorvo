use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use zorvo_lib::changes::{list_changes, ChangeKind};
use zorvo_lib::checkpoints::{create_checkpoint, restore_checkpoint, ReportedFile, Restored};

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

fn repo(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "zorvo-checkpoints-{tag}-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(dir.join("src")).expect("create repo");
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    git(&dir, &["config", "user.name", "Test"]);
    fs::write(dir.join(".gitignore"), ".env\nignored/\n").expect("write gitignore");
    fs::write(dir.join("src/app.ts"), "v1\n").expect("write app");
    fs::write(dir.join("keep.txt"), "keep\n").expect("write keep");
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "init"]);
    dir
}

fn git_path() -> PathBuf {
    PathBuf::from("git")
}

/// Files the agent first changed in the turn right after `checkpoint`.
fn changed_after(checkpoint: &str, list: &[&str]) -> Vec<ReportedFile> {
    list.iter()
        .map(|path| ReportedFile {
            path: path.to_string(),
            first_checkpoint: Some(checkpoint.to_string()),
            is_new_file: None,
            moved_from: None,
        })
        .collect()
}

fn checkpoint(dir: &Path) -> String {
    create_checkpoint(&git_path(), dir)
        .expect("checkpoint")
        .expect("in a repository")
}

fn restored(changed: usize) -> Restored {
    Restored {
        changed,
        kept: Vec::new(),
    }
}

#[test]
fn returns_none_outside_a_git_repository() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let plain = std::env::temp_dir().join(format!(
        "zorvo-checkpoints-nogit-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&plain).expect("create plain dir");

    let checkpoint = create_checkpoint(&git_path(), &plain).expect("non-git checkpoint");
    assert_eq!(checkpoint, None);

    fs::remove_dir_all(plain).ok();
}

#[test]
fn snapshots_pre_turn_edits_and_restores_across_modify_delete_create_and_stage() {
    let dir = repo("full");
    // Pre-existing uncommitted user edit before the turn starts.
    fs::write(dir.join("src/app.ts"), "user-pre-turn\n").expect("pre-turn modify");
    fs::write(dir.join("user-note.txt"), "keep-me\n").expect("pre-turn untracked");
    // Staged file the user already staged before the turn: index should remain clean after restore.
    fs::write(dir.join("pre-staged.txt"), "before\n").expect("pre-staged");
    git(&dir, &["add", "pre-staged.txt"]);

    let cp = create_checkpoint(&git_path(), &dir)
        .expect("checkpoint result")
        .expect("git checkpoint sha");
    // Real index still holds pre-staged.txt (unchanged by snapshot).
    assert_eq!(
        git(&dir, &["diff", "--cached", "--name-only"]),
        "pre-staged.txt"
    );

    // Simulate agent work during the turn.
    fs::write(dir.join("src/app.ts"), "agent-broke-this\n").expect("agent overwrite");
    fs::remove_file(dir.join("keep.txt")).expect("agent delete");
    fs::remove_file(dir.join("user-note.txt")).expect("agent delete untracked");
    fs::write(dir.join("agent-created.ts"), "new file\n").expect("agent create");
    fs::write(dir.join("agent-staged.ts"), "staged new\n").expect("agent stage");
    git(&dir, &["add", "agent-staged.ts"]);

    let changed = restore_checkpoint(
        &git_path(),
        &dir,
        &cp,
        &changed_after(
            &cp,
            &[
                "src/app.ts",
                "keep.txt",
                "user-note.txt",
                "agent-created.ts",
                "agent-staged.ts",
            ],
        ),
    )
    .expect("restore checkpoint");

    assert_eq!(changed, restored(5));
    assert_eq!(
        fs::read_to_string(dir.join("src/app.ts")).expect("read app"),
        "user-pre-turn\n"
    );
    assert_eq!(
        fs::read_to_string(dir.join("keep.txt")).expect("read keep"),
        "keep\n"
    );
    assert_eq!(
        fs::read_to_string(dir.join("user-note.txt")).expect("read user-note"),
        "keep-me\n"
    );
    assert!(!dir.join("agent-created.ts").exists());
    assert!(!dir.join("agent-staged.ts").exists());
    // Staged addition from the agent was unstaged cleanly too.
    assert!(!list_changes(&git_path(), &dir)
        .expect("list changes")
        .iter()
        .any(|c| c.path == "agent-staged.ts"));

    fs::remove_dir_all(dir).ok();
}

#[test]
fn leaves_gitignored_files_untouched_and_reports_zero_when_unchanged() {
    let dir = repo("ignored");
    fs::write(dir.join(".env"), "SECRET=abc\n").expect("write .env");
    fs::create_dir_all(dir.join("ignored")).expect("mkdir");
    fs::write(dir.join("ignored/cache.bin"), "cached\n").expect("write ignored");

    let cp = create_checkpoint(&git_path(), &dir)
        .expect("cp")
        .expect("sha");

    // Nothing changed -> 0 restored.
    assert_eq!(
        restore_checkpoint(&git_path(), &dir, &cp, &changed_after(&cp, &["src/app.ts"]))
            .expect("noop"),
        restored(0)
    );

    // Update .env and create a file inside ignored/ plus modify tracked file.
    fs::write(dir.join(".env"), "SECRET=updated\n").expect("update .env");
    fs::write(dir.join("ignored/more.bin"), "more\n").expect("write ignored more");
    fs::write(dir.join("src/app.ts"), "agent-edit\n").expect("edit tracked");

    let count = restore_checkpoint(
        &git_path(),
        &dir,
        &cp,
        &changed_after(&cp, &[".env", "ignored/more.bin", "src/app.ts"]),
    )
    .expect("restore");
    assert_eq!(count, restored(1));
    assert_eq!(
        fs::read_to_string(dir.join("src/app.ts")).expect("restored"),
        "v1\n"
    );
    assert_eq!(
        fs::read_to_string(dir.join(".env")).expect("env untouched"),
        "SECRET=updated\n"
    );
    assert!(dir.join("ignored/more.bin").exists());

    fs::remove_dir_all(dir).ok();
}

#[test]
fn works_before_first_commit_and_rejects_invalid_checkpoint() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let unborn = std::env::temp_dir().join(format!(
        "zorvo-checkpoints-unborn-{}-{nanos}",
        std::process::id()
    ));
    fs::create_dir_all(&unborn).expect("create unborn");
    git(&unborn, &["init", "-q", "-b", "main"]);
    fs::write(unborn.join("draft.txt"), "before turn\n").expect("write draft");

    let cp = create_checkpoint(&git_path(), &unborn)
        .expect("cp")
        .expect("sha");

    fs::write(unborn.join("draft.txt"), "after turn\n").expect("modify");
    fs::write(unborn.join("extra.txt"), "extra\n").expect("create");
    git(&unborn, &["add", "extra.txt"]);

    let changed = restore_checkpoint(
        &git_path(),
        &unborn,
        &cp,
        &changed_after(&cp, &["draft.txt", "extra.txt"]),
    )
    .expect("restore unborn");
    assert_eq!(changed, restored(2));
    assert_eq!(
        fs::read_to_string(unborn.join("draft.txt")).expect("read draft"),
        "before turn\n"
    );
    assert!(!unborn.join("extra.txt").exists());
    assert_eq!(
        list_changes(&git_path(), &unborn).expect("changes"),
        vec![zorvo_lib::changes::FileChange {
            path: "draft.txt".to_string(),
            old_path: None,
            kind: ChangeKind::Untracked,
        }]
    );

    assert!(restore_checkpoint(
        &git_path(),
        &unborn,
        "not-a-sha",
        &changed_after(&cp, &["draft.txt"])
    )
    .is_err());
    assert!(restore_checkpoint(
        &git_path(),
        &unborn,
        &"0".repeat(40),
        &changed_after(&cp, &["draft.txt"])
    )
    .is_err());

    fs::remove_dir_all(unborn).ok();
}

#[test]
fn restores_only_the_named_files_and_keeps_the_rest() {
    let dir = repo("scoped");
    let cp = create_checkpoint(&git_path(), &dir)
        .expect("cp")
        .expect("sha");

    // The agent's turn changes app.ts; meanwhile the user (or another session) adds a note,
    // edits keep.txt and un-ignores .env by editing .gitignore.
    fs::write(dir.join("src/app.ts"), "agent\n").expect("agent edit");
    fs::write(dir.join("notes.md"), "mine\n").expect("user note");
    fs::write(dir.join("keep.txt"), "user edit\n").expect("user edit");

    let changed = restore_checkpoint(&git_path(), &dir, &cp, &changed_after(&cp, &["src/app.ts"]))
        .expect("restore");

    assert_eq!(changed, restored(1));
    assert_eq!(
        fs::read_to_string(dir.join("src/app.ts")).expect("app"),
        "v1\n"
    );
    assert!(dir.join("notes.md").exists());
    assert_eq!(
        fs::read_to_string(dir.join("keep.txt")).expect("keep"),
        "user edit\n"
    );
    // Nothing named that the repository holds: nothing done.
    assert_eq!(
        restore_checkpoint(
            &git_path(),
            &dir,
            &cp,
            &changed_after(&cp, &["/etc/passwd", "../outside"])
        )
        .expect("outside"),
        restored(0)
    );

    fs::remove_dir_all(dir).ok();
}

#[test]
fn skips_nested_repositories_and_large_untracked_files() {
    let dir = repo("nested");
    let cp = create_checkpoint(&git_path(), &dir)
        .expect("cp")
        .expect("sha");

    // A nested repository appears (a worktree folder) and a large untracked render.
    let nested = dir.join("worktrees/x");
    fs::create_dir_all(&nested).expect("nested");
    git(&nested, &["init", "-q", "-b", "main"]);
    fs::write(nested.join("f.txt"), "nested\n").expect("nested file");
    let big = vec![b'x'; (zorvo_lib::checkpoints::MAX_UNTRACKED_BYTES + 1) as usize];
    fs::write(dir.join("render.mp4"), &big).expect("big file");
    fs::write(dir.join("src/app.ts"), "agent\n").expect("agent edit");

    let changed = restore_checkpoint(
        &git_path(),
        &dir,
        &cp,
        &changed_after(&cp, &["worktrees/x", "render.mp4", "src/app.ts"]),
    )
    .expect("restore despite the nested repository");

    assert_eq!(changed, restored(1));
    assert!(nested.join("f.txt").exists());
    assert!(dir.join("render.mp4").exists());
    assert_eq!(
        fs::read_to_string(dir.join("src/app.ts")).expect("app"),
        "v1\n"
    );

    fs::remove_dir_all(dir).ok();
}

#[test]
fn gives_up_a_checkpoint_that_runs_over_its_budget() {
    let dir = repo("budget");
    let checkpoint = zorvo_lib::checkpoints::create_checkpoint_within(
        &git_path(),
        &dir,
        std::time::Duration::ZERO,
    );
    assert!(checkpoint.is_err());

    fs::remove_dir_all(dir).ok();
}

/// What one report of a file says: its path, the checkpoint before the turn that first changed
/// it, and whether that change made the file.
fn report(path: &str, first_checkpoint: Option<&str>, is_new_file: Option<bool>) -> ReportedFile {
    ReportedFile {
        path: path.to_string(),
        first_checkpoint: first_checkpoint.map(str::to_string),
        is_new_file,
        moved_from: None,
    }
}

#[test]
fn gives_back_the_users_own_file_when_the_agent_edited_it_in_a_later_turn() {
    let dir = repo("users-file");
    let first = checkpoint(&dir);
    // Between the two messages the user writes notes.md, and the agent makes plan.md.
    fs::write(dir.join("notes.md"), "mine\n").expect("user note");
    let second = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "mine\nand the agent's\n").expect("agent edit");
    fs::write(dir.join("plan.md"), "agent\n").expect("agent file");

    // An agent that never read notes.md reports it as new: the later checkpoint knows better.
    let done = restore_checkpoint(
        &git_path(),
        &dir,
        &first,
        &[
            report("notes.md", Some(&second), Some(true)),
            report("plan.md", Some(&second), Some(true)),
        ],
    )
    .expect("restore");

    assert_eq!(
        fs::read_to_string(dir.join("notes.md")).expect("the user's file"),
        "mine\n"
    );
    assert!(!dir.join("plan.md").exists());
    assert_eq!(done, restored(2));
    fs::remove_dir_all(dir).ok();
}

#[test]
fn keeps_and_names_a_file_the_checkpoint_left_out() {
    let dir = repo("left-out");
    // Too large for a checkpoint, so it holds no copy of the user's file.
    let big = vec![b'x'; (zorvo_lib::checkpoints::MAX_UNTRACKED_BYTES + 1) as usize];
    fs::write(dir.join("data.csv"), &big).expect("user data");
    let first = checkpoint(&dir);
    fs::write(dir.join("data.csv"), "shrunk\n").expect("agent edit");
    fs::write(dir.join("src/app.ts"), "agent\n").expect("agent edit");

    let done = restore_checkpoint(
        &git_path(),
        &dir,
        &first,
        &[
            report("data.csv", Some(&first), Some(false)),
            report("src/app.ts", Some(&first), Some(false)),
        ],
    )
    .expect("restore");

    assert_eq!(
        done,
        Restored {
            changed: 1,
            kept: vec!["data.csv".to_string()],
        }
    );
    assert!(dir.join("data.csv").exists());
    fs::remove_dir_all(dir).ok();
}

#[test]
fn keeps_a_new_file_when_no_checkpoint_can_say_whose_it_is() {
    let dir = repo("unknown-owner");
    let first = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "mine\n").expect("write");
    fs::create_dir_all(dir.join("drafts")).expect("folder");
    fs::write(dir.join("drafts/one.md"), "mine\n").expect("write");
    let gone = "0".repeat(40);

    for before in [None, Some(gone.as_str()), Some("not-a-sha")] {
        let done = restore_checkpoint(
            &git_path(),
            &dir,
            &first,
            &[report("notes.md", before, Some(true))],
        )
        .expect("restore");
        assert_eq!(done.kept, ["notes.md"], "{before:?}");
    }
    // A folder the agent named says nothing about each file in it.
    let done = restore_checkpoint(
        &git_path(),
        &dir,
        &first,
        &[report("drafts", Some(&first), Some(true))],
    )
    .expect("restore");
    assert_eq!(done.kept, ["drafts/one.md"]);

    assert!(dir.join("notes.md").exists());
    assert!(dir.join("drafts/one.md").exists());
    fs::remove_dir_all(dir).ok();
}

#[test]
fn the_first_report_of_a_file_says_whose_it_is_however_its_path_is_written() {
    let dir = repo("two-names");
    let first = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "mine\n").expect("user note");
    let second = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "edited\n").expect("agent edit");
    let third = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "edited twice\n").expect("agent edit");
    let absolute = dir.join("notes.md").to_string_lossy().into_owned();

    restore_checkpoint(
        &git_path(),
        &dir,
        &first,
        &[
            report("./notes.md", Some(&second), Some(false)),
            report(&absolute, Some(&third), Some(false)),
        ],
    )
    .expect("restore");

    assert_eq!(
        fs::read_to_string(dir.join("notes.md")).expect("read"),
        "mine\n"
    );
    fs::remove_dir_all(dir).ok();
}

#[test]
fn gives_back_the_users_own_file_when_the_agent_moved_or_deleted_it() {
    let dir = repo("moved");
    let first = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "mine\n").expect("user note");
    fs::create_dir_all(dir.join("drafts")).expect("folder");
    fs::write(dir.join("drafts/one.md"), "mine too\n").expect("user draft");
    let second = checkpoint(&dir);
    fs::create_dir_all(dir.join("archive")).expect("folder");
    fs::rename(dir.join("notes.md"), dir.join("archive/notes.md")).expect("agent move");
    fs::remove_dir_all(dir.join("drafts")).expect("agent delete");

    // Neither the checkpoint nor the folder has them now: only the one between them does.
    let done = restore_checkpoint(
        &git_path(),
        &dir,
        &first,
        &[
            report("notes.md", Some(&second), None),
            report("archive/notes.md", Some(&second), None),
            report("drafts", Some(&second), None),
        ],
    )
    .expect("restore");

    assert_eq!(done, restored(3));
    assert_eq!(
        fs::read_to_string(dir.join("notes.md")).expect("the user's note"),
        "mine\n"
    );
    assert_eq!(
        fs::read_to_string(dir.join("drafts/one.md")).expect("the user's draft"),
        "mine too\n"
    );
    assert!(!dir.join("archive/notes.md").exists());
    fs::remove_dir_all(dir).ok();
}

#[test]
fn gives_back_the_users_own_file_when_nothing_else_differs_from_the_checkpoint() {
    let dir = repo("only-deleted");
    let first = checkpoint(&dir);
    fs::write(dir.join("notes.md"), "mine\n").expect("user note");
    let second = checkpoint(&dir);
    fs::remove_file(dir.join("notes.md")).expect("agent delete");
    // The folder is the first checkpoint again, without the note.
    assert_eq!(checkpoint(&dir), first);

    let done = restore_checkpoint(
        &git_path(),
        &dir,
        &first,
        &[report("notes.md", Some(&second), Some(false))],
    )
    .expect("restore");

    assert_eq!(done, restored(1));
    assert_eq!(
        fs::read_to_string(dir.join("notes.md")).expect("the user's note"),
        "mine\n"
    );
    fs::remove_dir_all(dir).ok();
}

#[test]
fn undoes_a_move_only_when_the_file_can_go_back_to_where_it_was() {
    let dir = repo("moved");
    fs::create_dir_all(dir.join("ignored")).expect("ignored folder");
    fs::write(dir.join("ignored/notes.md"), "the only copy\n").expect("write notes");
    let before = checkpoint(&dir);
    fs::rename(dir.join("keep.txt"), dir.join("moved.txt")).expect("move a tracked file");
    fs::rename(dir.join("ignored/notes.md"), dir.join("notes.md")).expect("move an ignored file");
    let moved = |path: &str, from: &str| ReportedFile {
        moved_from: Some(from.to_string()),
        ..report(path, Some(&before), None)
    };

    let result = restore_checkpoint(
        &git_path(),
        &dir,
        &before,
        &[
            moved("moved.txt", "keep.txt"),
            report("keep.txt", Some(&before), None),
            moved("notes.md", "ignored/notes.md"),
            report("ignored/notes.md", Some(&before), None),
        ],
    )
    .expect("restore");

    assert_eq!(result.kept, vec!["notes.md".to_string()]);
    assert_eq!(result.changed, 2);
    assert!(!dir.join("moved.txt").exists());
    assert_eq!(fs::read_to_string(dir.join("keep.txt")).unwrap(), "keep\n");
    assert_eq!(
        fs::read_to_string(dir.join("notes.md")).unwrap(),
        "the only copy\n"
    );
    fs::remove_dir_all(dir).ok();
}
