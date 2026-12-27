//! The new secrets of restores whose answer never came, as `device-secret-next` holds them: one
//! line each, oldest first, `<secret> <epoch ms> <hash of the typed code>`. Older versions wrote
//! the secret alone. The type holds a secret, so it derives no `Debug`.

/// How long the server may go on not knowing a secret before it is dropped. No restore the
/// server received is still under way after this.
const MAX_AGE_MS: i64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Unconfirmed {
    pub(super) secret: String,
    /// When the restore was last sent; `None` for a line an older version wrote.
    pub(super) at: Option<i64>,
    /// The code the user typed, hashed: which device this secret would open.
    pub(super) typed_hash: Option<String>,
}

impl Unconfirmed {
    pub(super) fn is_expired(&self, now: i64) -> bool {
        self.at
            .is_some_and(|at| now.saturating_sub(at) > MAX_AGE_MS)
    }

    fn line(&self) -> String {
        [
            Some(self.secret.clone()),
            self.at.map(|at| at.to_string()),
            self.typed_hash.clone(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ")
    }
}

pub(super) fn parse(text: &str) -> Vec<Unconfirmed> {
    text.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            Some(Unconfirmed {
                secret: words.next()?.to_string(),
                at: words.next().and_then(|at| at.parse().ok()),
                typed_hash: words.next().map(str::to_string),
            })
        })
        .collect()
}

pub(super) fn format(entries: &[Unconfirmed]) -> String {
    entries
        .iter()
        .map(Unconfirmed::line)
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_reads_back_as_written_and_a_bare_secret_is_one_entry() {
        let text = "ZRV-A 12 ab\nZRV-B 13 cd";
        assert!(format(&parse(text)) == text);
        let old = parse("ZRV-A");
        assert!(old.len() == 1 && old[0].secret == "ZRV-A");
        assert!(old[0].at.is_none() && old[0].typed_hash.is_none());
        assert!(!old[0].is_expired(i64::MAX));
        assert!(parse("").is_empty());
    }
}
