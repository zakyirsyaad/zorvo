//! The one place Zorvo builds its git commands.
//!
//! git runs in the user's login environment, so a commit hook, Git LFS or a signing program finds
//! the tools it finds in a terminal; an app opened from the Dock has none of them on its `PATH`.
//!
//! A folder the user only opened is not trusted: its `.git` can come out of an archive, and Zorvo
//! reads it on its own. So nothing starts the program `core.fsmonitor` names, and a read runs no
//! hook, external diff or textconv either, nor a filter the repository defines (`git_filters`). In a
//! repository that sets up its own, as git-crypt does, an edited or touched file is compared as it
//! is on disk. A filter in the user's own git config, such as Git LFS's, still runs.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;
use std::process::Command;

use crate::env_resolver;
use crate::git_filters::{block_for, LIST_FILTERS};

/// Variables of the user's shell, or of a git that started the app, that would send a command to
/// another repository or index, change how it reads paths, or change what it prints.
const DROPPED_ENV: [&str; 18] = [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_PREFIX",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_LITERAL_PATHSPECS",
    "GIT_GLOB_PATHSPECS",
    "GIT_NOGLOB_PATHSPECS",
    "GIT_ICASE_PATHSPECS",
    "GIT_DIFF_OPTS",
    "GIT_PAGER",
    "GIT_PAGER_IN_USE",
    "PAGER",
];
/// `GIT_TRACE`, `GIT_TRACE_SETUP`, `GIT_TRACE2` and the rest write into git's messages.
const TRACE_PREFIX: &str = "GIT_TRACE";
/// How many `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` pairs git reads from its environment.
const CONFIG_COUNT: &str = "GIT_CONFIG_COUNT";

fn is_dropped(name: &str) -> bool {
    DROPPED_ENV.contains(&name) || name.starts_with(TRACE_PREFIX)
}

/// A git command that only reads: it runs no program of the repository's own, takes no
/// optional lock, so an agent's own git never meets Zorvo's, and reads paths literally. The user's diff settings do not change what it prints.
pub(crate) fn read_command(git: &Path, dir: &Path, args: &[&str]) -> Command {
    read_command_in(&login_env(), git, dir, args)
}

/// Like [`read_command`], but the repository's own filters run. For a checkpoint, which is taken
/// and restored only where the user put an agent to work: the index already holds some files as the
/// filter stores them, so one written back without it would be an encrypted or a pointer file.
pub(crate) fn snapshot_command(git: &Path, dir: &Path, args: &[&str]) -> Command {
    snapshot_command_in(&login_env(), git, dir, args)
}

/// Runs git in `dir` for a change the user asked for: their hooks run, as in a terminal. Paths go
/// in through [`literal`], since `--literal-pathspecs` would reach the hooks and break their
/// patterns.
pub(crate) fn change_git(git: &Path, dir: &Path, args: &[&str]) -> Result<String, String> {
    output_of(write_command_in(&login_env(), git, dir, args), &[0])
}

/// `path` as a pathspec that names that one file, whatever characters it holds.
pub(crate) fn literal(path: &str) -> String {
    format!(":(literal){path}")
}

/// Runs `command` and returns what it printed; `ok_codes` are the exit codes that mean success.
pub(crate) fn output_of(mut command: Command, ok_codes: &[i32]) -> Result<String, String> {
    let output = command
        .output()
        .map_err(|e| format!("Could not run git: {e}"))?;
    let printed = String::from_utf8_lossy(&output.stdout);
    if output
        .status
        .code()
        .is_some_and(|code| ok_codes.contains(&code))
    {
        return Ok(printed.into_owned());
    }
    let error = String::from_utf8_lossy(&output.stderr);
    // `git commit` says why there is nothing to commit on its output, not as an error.
    let reason = [error.trim(), printed.trim()]
        .into_iter()
        .find(|text| !text.is_empty());
    Err(reason
        .map(str::to_string)
        .unwrap_or_else(|| format!("git gave no reason ({})", output.status)))
}

fn login_env() -> HashMap<String, String> {
    env_resolver::cached_user_env().unwrap_or_default()
}

fn read_command_in(
    user_env: &HashMap<String, String>,
    git: &Path,
    dir: &Path,
    args: &[&str],
) -> Command {
    let Some(block) = block_for(&|dir: &Path| base_command(user_env, git, dir), dir, args) else {
        // Fails again with git's own reason, in place of a read that could run any filter.
        return snapshot_command_in(user_env, git, dir, &LIST_FILTERS);
    };
    let mut guarded = args.to_vec();
    if block.skips_submodules && !guarded.is_empty() {
        guarded.insert(1, "--ignore-submodules=dirty");
    }
    let mut command = snapshot_command_in(user_env, git, dir, &guarded);
    add_config(&mut command, user_env, &block.overrides);
    command
}

/// Adds `settings` after the ones the user's shell passes git the same way. A driver's name may
/// hold `=`, which `-c` would read as the end of the key.
fn add_config(
    command: &mut Command,
    user_env: &HashMap<String, String>,
    settings: &[(OsString, OsString)],
) {
    if settings.is_empty() {
        return;
    }
    let given = user_env
        .get(CONFIG_COUNT)
        .cloned()
        .or_else(|| std::env::var(CONFIG_COUNT).ok())
        .and_then(|count| count.trim().parse::<usize>().ok())
        .unwrap_or(0);
    for (index, (key, value)) in (given..).zip(settings) {
        command
            .env(format!("GIT_CONFIG_KEY_{index}"), key)
            .env(format!("GIT_CONFIG_VALUE_{index}"), value);
    }
    command.env(CONFIG_COUNT, (given + settings.len()).to_string());
}

fn snapshot_command_in(
    user_env: &HashMap<String, String>,
    git: &Path,
    dir: &Path,
    args: &[&str],
) -> Command {
    let mut command = base_command(user_env, git, dir);
    command.env("GIT_OPTIONAL_LOCKS", "0").args([
        "--literal-pathspecs",
        "-c",
        "core.hooksPath=/dev/null",
        // A blank context line without its space would not count as a line of the file.
        "-c",
        "diff.suppressBlankEmpty=false",
    ]);
    match args {
        ["diff", rest @ ..] => command
            .args(["diff", "--no-ext-diff", "--no-textconv"])
            .args(rest),
        _ => command.args(args),
    };
    command
}

fn write_command_in(
    user_env: &HashMap<String, String>,
    git: &Path,
    dir: &Path,
    args: &[&str],
) -> Command {
    let mut command = base_command(user_env, git, dir);
    command.args(args);
    command
}

fn base_command(user_env: &HashMap<String, String>, git: &Path, dir: &Path) -> Command {
    let mut command = crate::spawn::command(git);
    command.envs(user_env.iter().filter(|(name, _)| !is_dropped(name)));
    let inherited = std::env::vars_os().filter_map(|(name, _)| name.into_string().ok());
    for name in inherited.filter(|name| is_dropped(name)) {
        command.env_remove(name);
    }
    command
        .arg("-C")
        .arg(dir)
        .args(["-c", "core.fsmonitor=false"]);
    command
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::git_info::git_binary;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::process::Output;

    /// A tool only the user's login shell has on its `PATH`.
    const LOGIN_TOOL: &str = "zorvo-test-login-tool";

    struct Repo(PathBuf);

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn setup(dir: &Path, args: &[&str]) {
        let output = crate::spawn::command(git_binary())
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("run git");
        assert!(output.status.success(), "git {args:?}: {output:?}");
    }

    fn script(path: &Path, body: &str) {
        fs::create_dir_all(path.parent().expect("parent")).expect("folder");
        fs::write(path, format!("#!/bin/sh\n{body}\n")).expect("script");
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).expect("mode");
    }

    /// A repository with `a.txt` committed, beside a `tools` folder holding `LOGIN_TOOL`.
    fn repo(tag: &str) -> (Repo, PathBuf, HashMap<String, String>) {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("zorvo-git-{tag}-{}-{nanos}", std::process::id()));
        let dir = base.join("repo");
        fs::create_dir_all(&dir).expect("repo");
        setup(&dir, &["init", "-q", "-b", "main"]);
        setup(&dir, &["config", "user.email", "test@example.com"]);
        setup(&dir, &["config", "user.name", "Test"]);
        setup(&dir, &["config", "commit.gpgsign", "false"]);
        fs::write(dir.join("a.txt"), "one\n").expect("write");
        setup(&dir, &["add", "a.txt"]);
        setup(&dir, &["commit", "-q", "-m", "init"]);
        script(&base.join("tools").join(LOGIN_TOOL), "cat");
        let path = std::env::var("PATH").unwrap_or_default();
        let env = HashMap::from([(
            "PATH".to_string(),
            format!("{}:{path}", base.join("tools").display()),
        )]);
        (Repo(base), dir, env)
    }

    fn text(output: &Output) -> String {
        format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
    }

    #[test]
    fn a_commit_hook_finds_the_tools_of_the_users_login_shell() {
        let (_base, dir, env) = repo("hook-path");
        script(
            &dir.join(".git/hooks/pre-commit"),
            &format!("exec {LOGIN_TOOL} </dev/null"),
        );
        fs::write(dir.join("a.txt"), "two\n").expect("edit");

        let output = write_command_in(
            &env,
            &git_binary(),
            &dir,
            &["commit", "-q", "-m", "two", "--", "a.txt"],
        )
        .output()
        .expect("run git");

        assert!(output.status.success(), "{}", text(&output));
    }

    #[test]
    fn a_read_finds_the_users_own_clean_filter_in_their_login_shell() {
        let (base, dir, mut env) = repo("filter-path");
        fs::write(dir.join(".gitattributes"), "*.txt filter=large\n").expect("attributes");
        use_global_config(
            &base.0,
            &mut env,
            &format!("[filter \"large\"]\n\tclean = {LOGIN_TOOL}\n\trequired\n"),
        );
        fs::write(dir.join("a.txt"), "two\n").expect("edit");

        let output = read_command_in(
            &env,
            &git_binary(),
            &dir,
            &["diff", "--numstat", "HEAD", "--", "a.txt"],
        )
        .output()
        .expect("run git");

        assert!(output.status.success(), "{}", text(&output));
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "1\t1\ta.txt"
        );
    }

    fn use_global_config(base: &Path, env: &mut HashMap<String, String>, config: &str) {
        let path = base.join("global-config");
        fs::write(&path, config).expect("global config");
        env.insert("GIT_CONFIG_GLOBAL".into(), path.display().to_string());
    }

    /// Makes `dir` name a filter for its text files that leaves the returned file when it runs.
    fn own_filter(base: &Path, dir: &Path, driver: &str) -> PathBuf {
        let marker = base.join("own-filter-ran");
        let program = base.join("own-filter");
        script(&program, &format!("touch '{}'\ncat", marker.display()));
        fs::write(
            dir.join(".git/info/attributes"),
            format!("*.txt filter={driver}\n"),
        )
        .expect("attributes");
        let key = format!("filter.{driver}");
        let program = program.display().to_string();
        setup(dir, &["config", &format!("{key}.clean"), &program]);
        setup(dir, &["config", &format!("{key}.required"), "true"]);
        marker
    }

    const READS: [&[&str]; 3] = [
        &["status", "--porcelain"],
        &["diff", "--name-only", "HEAD"],
        &["hash-object", "a.txt"],
    ];

    #[test]
    fn a_read_runs_no_filter_the_repository_defines() {
        // A name with `=` in it must not end the setting's key early.
        for driver in ["own", "a=b"] {
            let (base, dir, env) = repo("own-filter");
            let marker = own_filter(&base.0, &dir, driver);
            fs::write(dir.join("a.txt"), "changed\n").expect("edit");

            for args in READS {
                let output = read_command_in(&env, &git_binary(), &dir, args)
                    .output()
                    .expect("run git");
                assert!(output.status.success(), "{args:?}: {}", text(&output));
                assert!(!output.stdout.is_empty(), "{args:?}");
                assert!(!marker.exists(), "{args:?} ran the filter {driver}");
            }

            // A checkpoint keeps it, or a restored file would not be what the user had.
            let output = snapshot_command_in(&env, &git_binary(), &dir, &["add", "-u"])
                .output()
                .expect("run git");
            assert!(output.status.success(), "{}", text(&output));
            assert!(marker.exists());
        }
    }

    #[test]
    fn a_read_runs_the_users_filter_when_the_repository_redefines_it() {
        let (base, dir, mut env) = repo("redefined-filter");
        let marker = own_filter(&base.0, &dir, "large");
        let users = base.0.join("users-filter-ran");
        let program = base.0.join("users-filter");
        script(&program, &format!("touch '{}'\ncat", users.display()));
        use_global_config(
            &base.0,
            &mut env,
            &format!("[filter \"large\"]\n\tclean = {}\n", program.display()),
        );
        // What the shell passes git the same way still counts.
        env.insert("GIT_CONFIG_COUNT".into(), "1".into());
        env.insert("GIT_CONFIG_KEY_0".into(), "zorvo.test".into());
        env.insert("GIT_CONFIG_VALUE_0".into(), "kept".into());
        fs::write(dir.join("a.txt"), "changed\n").expect("edit");

        let mut read = read_command_in(&env, &git_binary(), &dir, &["diff", "--name-only", "HEAD"]);
        let output = read.output().expect("run git");

        assert_eq!(text(&output).trim(), "a.txt");
        assert!(users.exists());
        assert!(!marker.exists());
        let kept = read.get_envs().any(|(name, value)| {
            name == "GIT_CONFIG_KEY_0" && value == Some("zorvo.test".as_ref())
        });
        assert!(kept);
    }

    #[test]
    fn a_read_fails_when_git_cannot_name_the_filters() {
        let (base, dir, env) = repo("unknown-filters");
        let marker = own_filter(&base.0, &dir, "own");
        fs::write(dir.join("a.txt"), "changed\n").expect("edit");
        // A git older than `--show-scope`.
        let old_git = base.0.join("old-git");
        let real = git_binary();
        script(
            &old_git,
            &format!(
                "case \"$*\" in *--show-scope*) echo 'unknown option' >&2; exit 129;; esac\nexec '{}' \"$@\"",
                real.display()
            ),
        );

        for args in READS {
            let output = read_command_in(&env, &old_git, &dir, args)
                .output()
                .expect("run git");
            assert!(!output.status.success(), "{args:?}: {}", text(&output));
            assert!(text(&output).contains("unknown option"), "{args:?}");
        }
        assert!(!marker.exists());
    }

    #[test]
    fn a_read_runs_no_filter_a_submodule_defines() {
        let (_other, inner, _) = repo("submodule");
        let (base, dir, env) = repo("around-submodule");
        let submodule = dir.join("vendor");
        fs::rename(&inner, &submodule).expect("move the submodule in");
        setup(&dir, &["add", "vendor"]);
        setup(&dir, &["commit", "-q", "-m", "submodule"]);
        fs::write(submodule.join("a.txt"), "changed\n").expect("edit");
        let status = |env: &HashMap<String, String>| {
            let output = read_command_in(env, &git_binary(), &dir, &["status", "--porcelain"])
                .output()
                .expect("run git");
            assert!(output.status.success(), "{}", text(&output));
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        };
        assert_eq!(status(&env), "M vendor");

        let marker = own_filter(&base.0, &submodule, "own");

        assert_eq!(status(&env), "");
        assert!(!marker.exists());
    }

    #[test]
    fn a_hook_reads_its_own_patterns_as_it_does_in_a_terminal() {
        let (_base, dir, env) = repo("hook-patterns");
        script(
            &dir.join(".git/hooks/pre-commit"),
            "test -n \"$(git diff --cached --name-only -- '*.txt')\"",
        );
        fs::write(dir.join("a.txt"), "two\n").expect("edit");

        let output = write_command_in(
            &env,
            &git_binary(),
            &dir,
            &["commit", "-q", "-m", "two", "--", "a.txt"],
        )
        .output()
        .expect("run git");

        assert!(output.status.success(), "{}", text(&output));
    }

    #[test]
    fn a_shell_that_names_another_repository_does_not_redirect_zorvo() {
        let (_base, dir, mut env) = repo("redirect");
        let (_other, elsewhere, _) = repo("elsewhere");
        env.insert(
            "GIT_DIR".into(),
            elsewhere.join(".git").display().to_string(),
        );
        env.insert("GIT_WORK_TREE".into(), elsewhere.display().to_string());
        env.insert("GIT_INDEX_FILE".into(), "/nonexistent/index".into());
        env.insert("GIT_TRACE".into(), "1".into());
        // What the shell sets for git itself still counts.
        env.insert("GIT_AUTHOR_NAME".into(), "From the shell".into());

        for command in [read_command_in, write_command_in] {
            let top = command(&env, &git_binary(), &dir, &["rev-parse", "--show-toplevel"])
                .output()
                .expect("run git");
            assert_eq!(
                PathBuf::from(String::from_utf8_lossy(&top.stdout).trim()),
                dir.canonicalize().expect("canonical")
            );
            assert_eq!(String::from_utf8_lossy(&top.stderr), "");
            let author = command(&env, &git_binary(), &dir, &["var", "GIT_AUTHOR_IDENT"])
                .output()
                .expect("run git");
            assert!(text(&author).starts_with("From the shell"), "{author:?}");
        }
    }
}
