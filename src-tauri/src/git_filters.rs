//! Keeps the filter programs a repository names for itself out of the git commands Zorvo reads
//! with. `filter.<driver>.clean` and `.process` name programs git runs on a changed file, and a
//! repository's own config can come out of an archive. One the user set up (their global or system
//! config, as `git lfs install` does) is theirs and still runs.

use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::process::Command;

/// The subcommands Zorvo reads with that hash a file of the folder, which is when a filter runs.
const HASHING: [&str; 3] = ["status", "diff", "hash-object"];
/// The scopes `git config --show-scope` gives settings the user made, not the repository.
const TRUSTED_SCOPES: [&[u8]; 3] = [b"system", b"global", b"command"];
const GITLINK: &[u8] = b"160000 ";
/// Submodules nested deeper than this count as having a filter.
const MAX_DEPTH: usize = 8;

/// One `filter.<driver>.<name>` setting.
struct Setting {
    is_own: bool,
    key: OsString,
    value: OsString,
}

/// What a read needs so that no filter of the repository runs.
#[derive(Default)]
pub(crate) struct Block {
    /// Settings that win over the repository's: the user's own value, or none.
    pub(crate) overrides: Vec<(OsString, OsString)>,
    /// A submodule defines a filter. Its git reads its own config, which no override reaches, so
    /// it must not be asked what changed inside.
    pub(crate) skips_submodules: bool,
}

/// What reading `dir` with `args` needs. `git` makes a git command that runs in a folder.
pub(crate) fn block_for(git: &dyn Fn(&Path) -> Command, dir: &Path, args: &[&str]) -> Block {
    if !args.first().is_some_and(|name| HASHING.contains(name)) {
        return Block::default();
    }
    Block {
        overrides: overrides_of(&settings_of(git(dir))),
        skips_submodules: has_filtering_submodule(git, dir, 0),
    }
}

fn overrides_of(settings: &[Setting]) -> Vec<(OsString, OsString)> {
    let own: BTreeSet<&OsString> = settings
        .iter()
        .filter(|setting| setting.is_own)
        .map(|setting| &setting.key)
        .collect();
    own.into_iter()
        .map(|key| {
            let trusted = settings
                .iter()
                .rev()
                .find(|setting| !setting.is_own && setting.key == *key);
            let value = trusted.map_or_else(|| off_value(key), |setting| setting.value.clone());
            (key.clone(), value)
        })
        .collect()
}

/// An empty program is none; a filter that is required and has none would fail the command.
fn off_value(key: &OsStr) -> OsString {
    let is_required = key.as_bytes().ends_with(b".required");
    OsString::from(if is_required { "false" } else { "" })
}

/// The filters git knows of in a folder, in the order it reads them. Reading them runs nothing.
fn settings_of(mut git: Command) -> Vec<Setting> {
    git.args(["config", "--show-scope", "-z", "--get-regexp", r"^filter\."]);
    let Ok(output) = git.output() else {
        return Vec::new();
    };
    let mut settings = Vec::new();
    let mut fields = output.stdout.split(|byte| *byte == 0);
    while let (Some(scope), Some(entry)) = (fields.next(), fields.next()) {
        let end = entry.iter().position(|byte| *byte == b'\n');
        settings.push(Setting {
            is_own: !TRUSTED_SCOPES.contains(&scope),
            key: OsStr::from_bytes(&entry[..end.unwrap_or(entry.len())]).to_os_string(),
            // A name with no value means true.
            value: end.map_or_else(
                || OsString::from("true"),
                |end| OsStr::from_bytes(&entry[end + 1..]).to_os_string(),
            ),
        });
    }
    settings
}

/// Whether a submodule checked out in `dir`'s repository, or one inside it, defines a filter.
fn has_filtering_submodule(git: &dyn Fn(&Path) -> Command, dir: &Path, depth: usize) -> bool {
    let mut listing = in_repository_of(git, dir, depth);
    listing.args(["ls-files", "-s", "-z", "--", ":/"]);
    let Ok(output) = listing.output() else {
        return false;
    };
    output
        .stdout
        .split(|byte| *byte == 0)
        .filter(|entry| entry.starts_with(GITLINK))
        .filter_map(|entry| {
            let tab = entry.iter().position(|byte| *byte == b'\t')?;
            Some(dir.join(OsStr::from_bytes(&entry[tab + 1..])))
        })
        .filter(|submodule| submodule.join(".git").symlink_metadata().is_ok())
        .any(|submodule| {
            depth >= MAX_DEPTH
                || settings_of(in_repository_of(git, &submodule, depth + 1))
                    .iter()
                    .any(|setting| setting.is_own)
                || has_filtering_submodule(git, &submodule, depth + 1)
        })
}

/// git in `dir`. In a submodule it never looks above that folder, or one whose `.git` is broken
/// would be read as the repository around it, again and again.
fn in_repository_of(git: &dyn Fn(&Path) -> Command, dir: &Path, depth: usize) -> Command {
    let mut command = git(dir);
    let above = dir
        .canonicalize()
        .ok()
        .and_then(|dir| dir.parent().map(Path::to_path_buf));
    if let (true, Some(above)) = (depth > 0, above) {
        command.env("GIT_CEILING_DIRECTORIES", above);
    }
    command
}
