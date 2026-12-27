//! Recovery: moving a device to this Mac with a recovery code, settling the
//! recoveries left in `device-secret-next`, and forgetting a device.

use std::sync::atomic::Ordering;

use super::super::client::Balance;
use super::super::device::{
    new_recovery_code, normalize_recovery_code, secret_hash, DEVICE_SECRET, DEVICE_SECRET_NEXT,
    NEARAI_KEY,
};
use super::super::local_state::LocalState;
use super::super::unconfirmed::{self, Unconfirmed};
use super::super::PrivateError;
use super::{has_own_credits, lock, now_millis, PrivateMode, ROTATION_WINDOW_MS};

/// For how long after a restore was sent every read asks about its secret.
const ASK_EVERY_TIME_MS: i64 = 10 * 60 * 1000;
/// How often an older one is asked about. The server counts each ask as a wrong
/// secret and allows 60 an hour for everyone behind one address.
const ASK_AGAIN_MS: i64 = 60 * 60 * 1000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Ask {
    /// The user restores or forgets a device: the answer decides what happens.
    Always,
    /// A read that happens by itself: an older secret waits its turn.
    WhenDue,
}

impl PrivateMode {
    pub(super) fn finish_recovery(
        &self,
        fresh: bool,
    ) -> Result<Option<(String, Balance)>, PrivateError> {
        let _guard = lock(&self.handover);
        self.finish_recovery_locked(fresh)
    }

    /// Settles the recoveries left in `device-secret-next`, with `handover` held:
    /// a balance with one's secret that succeeds means the server took it, so it
    /// is promoted. A `401` only means the server does not know the secret yet: a
    /// recovery can still wait there for the device's lock, so the secret stays
    /// and is asked about again, once an hour when the restore is not recent. Any
    /// other error leaves everything for next time.
    pub(super) fn finish_recovery_locked(
        &self,
        fresh: bool,
    ) -> Result<Option<(String, Balance)>, PrivateError> {
        let settled = self.settle_unconfirmed(fresh, Ask::WhenDue)?;
        Ok(settled.map(|(entry, balance)| (entry.secret, balance)))
    }

    fn settle_unconfirmed(
        &self,
        fresh: bool,
        ask: Ask,
    ) -> Result<Option<(Unconfirmed, Balance)>, PrivateError> {
        for entry in self.unconfirmed()? {
            let current = self.store.get(DEVICE_SECRET)?;
            if current.as_deref() == Some(entry.secret.as_str()) {
                // Already promoted; only its delete failed.
                self.drop_unconfirmed(&entry.secret)?;
                continue;
            }
            if ask == Ask::WhenDue && !self.is_ask_due(&entry) {
                continue;
            }
            match self.api.balance(&entry.secret, fresh) {
                Ok(balance) => {
                    if self.is_in_use(current.as_deref(), fresh)? {
                        continue;
                    }
                    self.promote(&entry.secret, false)?;
                    self.remember_balance(&balance);
                    return Ok(Some((entry, balance)));
                }
                Err(PrivateError::Unauthorized) => {
                    self.note_asked(&entry.secret);
                    self.note_unknown(entry);
                }
                // The server looks a secret up before it counts, so only one it does not
                // know is answered this; this Mac's own device still works.
                Err(PrivateError::RateLimited) => self.note_asked(&entry.secret),
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    }

    fn is_ask_due(&self, entry: &Unconfirmed) -> bool {
        let now = now_millis();
        let is_recent = entry
            .at
            .is_none_or(|at| now.saturating_sub(at) < ASK_EVERY_TIME_MS);
        // A time ahead of now means the clock was set back; it counts as passed.
        let was_just_asked = lock(&self.unknown_at)
            .get(&entry.secret)
            .is_some_and(|at| (0..ASK_AGAIN_MS).contains(&now.saturating_sub(*at)));
        is_recent || !was_just_asked
    }

    fn note_asked(&self, secret: &str) {
        lock(&self.unknown_at).insert(secret.to_string(), now_millis());
    }

    /// Whether `current` still opens a device with credits of its own. Since an
    /// unconfirmed recovery no longer keeps this Mac's device from being used,
    /// one that goes through late must not replace the only copy of a secret
    /// that got credits meanwhile. A secret the server no longer knows is free
    /// to go: that is this Mac's own code restored.
    fn is_in_use(&self, current: Option<&str>, fresh: bool) -> Result<bool, PrivateError> {
        let Some(current) = current.filter(|_| has_own_credits(&self.load_state())) else {
            return Ok(false);
        };
        match self.api.balance(current, fresh) {
            Ok(_) => Ok(true),
            Err(PrivateError::Unauthorized) => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn unconfirmed(&self) -> Result<Vec<Unconfirmed>, PrivateError> {
        let text = self.store.get(DEVICE_SECRET_NEXT)?.unwrap_or_default();
        Ok(unconfirmed::parse(&text))
    }

    /// Keeps `entry` as the newest unconfirmed secret, in place of an older line of its own.
    fn keep_unconfirmed(&self, entry: Unconfirmed) -> Result<(), PrivateError> {
        let mut entries = self.unconfirmed()?;
        entries.retain(|other| other.secret != entry.secret);
        entries.push(entry);
        self.store
            .set(DEVICE_SECRET_NEXT, &unconfirmed::format(&entries))
    }

    fn drop_unconfirmed(&self, secret: &str) -> Result<(), PrivateError> {
        let mut entries = self.unconfirmed()?;
        entries.retain(|entry| entry.secret != secret);
        if entries.is_empty() {
            return self.store.delete(DEVICE_SECRET_NEXT);
        }
        self.store
            .set(DEVICE_SECRET_NEXT, &unconfirmed::format(&entries))
    }

    /// The server does not know `entry`'s secret. It is dropped only when that has been so for
    /// long; one without a date gets today's. Best effort: a failed write is tried next time.
    fn note_unknown(&self, entry: Unconfirmed) {
        let now = now_millis();
        let _ = if entry.is_expired(now) {
            self.drop_unconfirmed(&entry.secret)
        } else if entry.at.is_none() {
            self.keep_unconfirmed(Unconfirmed {
                at: Some(now),
                ..entry
            })
        } else {
            Ok(())
        };
    }

    /// Makes `next` this Mac's secret once the server holds its hash. The old
    /// key is dropped (the server revokes it and rotates a new one in, which
    /// is expected for a while), the device is no longer moved, and the new
    /// code has not been saved by the user yet. The last balance is dropped
    /// too unless the device is the one this Mac already had (`same_device`,
    /// its own code restored): another device's balance says nothing about
    /// this one, and a top-up's baseline must never be read from it.
    fn promote(&self, next: &str, same_device: bool) -> Result<(), PrivateError> {
        self.store.delete(NEARAI_KEY)?;
        self.store.set(DEVICE_SECRET, next)?;
        self.registered.store(true, Ordering::SeqCst);
        *lock(&self.unsaved_key) = None;
        // A leftover copy equals the secret now; `settle_unconfirmed`
        // drops it next time without promoting it again.
        let _ = self.drop_unconfirmed(next);
        self.change_state(|old| LocalState {
            recovery_saved: false,
            recovery_prompted: false,
            moved: false,
            rotation_expected_until: Some(now_millis().saturating_add(ROTATION_WINDOW_MS)),
            last_balance: if same_device { old.last_balance } else { None },
            ..old
        });
        Ok(())
    }

    /// Moves the device behind the typed code to this Mac and returns this
    /// Mac's new code. The new code is stored under `device-secret-next`
    /// before the server is called, so it is never lost: a failure after the
    /// server took it is finished by the next `status`. The same code typed
    /// again sends the same new secret, so whichever try the server takes, this
    /// Mac holds the secret it stored.
    pub fn recover(&self, input: &str) -> Result<String, PrivateError> {
        let typed = normalize_recovery_code(input).ok_or(PrivateError::BadCode)?;
        let _guard = lock(&self.handover);
        let typed_hash = secret_hash(&typed);
        if let Some((entry, _)) = self.settle_unconfirmed(false, Ask::Always)? {
            // An earlier restore of another code is not the answer to this one.
            if entry.typed_hash.is_none_or(|hash| hash == typed_hash) {
                return Ok(entry.secret);
            }
        }
        let same_device = self.is_own_code(&typed)?;
        // Only a secret this Mac still holds has credits to orphan: with the
        // Keychain item lost, a leftover balance in the state file must not
        // block the restore that brings the credits back.
        let has_own_secret = self.store.get(DEVICE_SECRET)?.is_some();
        if !same_device && has_own_secret && has_own_credits(&self.load_state()) {
            return Err(PrivateError::HasOwnCredits);
        }
        let earlier = self
            .unconfirmed()?
            .into_iter()
            .find(|entry| entry.typed_hash.as_deref() == Some(typed_hash.as_str()));
        let is_retry = earlier.is_some();
        let new = match earlier {
            Some(entry) => entry.secret,
            None => new_recovery_code()?,
        };
        self.keep_unconfirmed(Unconfirmed {
            secret: new.clone(),
            at: Some(now_millis()),
            typed_hash: Some(typed_hash),
        })?;
        match self.api.recover(&typed, &secret_hash(&new)) {
            Ok(()) => {
                self.promote(&new, same_device)?;
                self.remember_recovered_balance(&new);
                Ok(new)
            }
            Err(PrivateError::BadRequest) if is_retry => {
                self.settle_refused_retry(&new, same_device)
            }
            Err(PrivateError::BadRequest) => {
                self.drop_unconfirmed(&new)?;
                Err(PrivateError::BadCode)
            }
            Err(error) => Err(error),
        }
    }

    /// The server no longer has a device behind the typed code. Either the earlier try moved it
    /// to `secret`, or neither try ever will.
    fn settle_refused_retry(
        &self,
        secret: &str,
        same_device: bool,
    ) -> Result<String, PrivateError> {
        match self.api.balance(secret, false) {
            Ok(balance) => {
                self.promote(secret, same_device)?;
                self.remember_balance(&balance);
                Ok(secret.to_string())
            }
            Err(PrivateError::Unauthorized) => {
                self.drop_unconfirmed(secret)?;
                Err(PrivateError::BadCode)
            }
            Err(error) => Err(error),
        }
    }

    /// Reads and keeps the balance of the device a recovery just brought here,
    /// so its credits guard Forget and another restore before the next status.
    /// Best effort: the recovery has happened either way, and the next status
    /// reads the balance again.
    fn remember_recovered_balance(&self, secret: &str) {
        if let Ok(balance) = self.api.balance(secret, false) {
            self.remember_balance(&balance);
        }
    }

    /// Whether `typed` (canonical) is this Mac's own code. Restoring another
    /// Mac's code here would orphan this Mac's own credits or top-up, so
    /// `recover` refuses that; this Mac's own code is allowed: it re-issues a
    /// key that was never collected. A moved device has nothing left here to
    /// orphan.
    fn is_own_code(&self, typed: &str) -> Result<bool, PrivateError> {
        Ok(self
            .store
            .get(DEVICE_SECRET)?
            .is_some_and(|own| normalize_recovery_code(&own).as_deref() == Some(typed)))
    }

    /// The recovery code, for the UI to show.
    pub fn recovery_code(&self) -> Result<String, PrivateError> {
        self.device_secret()
    }

    pub fn mark_recovery(&self, saved: bool) -> Result<(), PrivateError> {
        self.update_state(|old| LocalState {
            recovery_saved: saved,
            recovery_prompted: true,
            ..old
        })
        .map(|_| ())
    }

    /// Deletes the device's Keychain items (its secrets, its key and the keys of
    /// its capped sessions) and resets the state file. The user's own NEAR AI
    /// key is not the device's and stays, with its date. The UI offers
    /// it only for a moved device; these guards keep a stray call from
    /// wiping credits:
    /// - a recovery in flight that cannot be settled: `Unreachable`, since
    ///   `device-secret-next` may be the only working secret;
    /// - a recovery settled by this very call: `Unreachable`, since the user
    ///   has not seen the recovered device's code yet (the next status shows it);
    /// - a device that is not moved and has credits or a top-up: `HasOwnCredits`.
    ///
    /// The secret of a recovery the server does not know yet stays, since the
    /// recovery may still go through.
    ///
    /// Without a device it only resets the state file.
    pub fn forget_device(&self) -> Result<(), PrivateError> {
        let _guard = lock(&self.handover);
        match self.settle_unconfirmed(false, Ask::Always) {
            Ok(None) => {}
            Ok(Some(_)) => return Err(PrivateError::Unreachable),
            Err(PrivateError::Keychain) => return Err(PrivateError::Keychain),
            Err(_) => return Err(PrivateError::Unreachable),
        }
        if self.store.get(DEVICE_SECRET)?.is_some() && has_own_credits(&self.load_state()) {
            return Err(PrivateError::HasOwnCredits);
        }
        // The capped sessions' keys belong to the device's workspace; once the
        // state file is reset nothing would name them, so they go first. This is
        // a clean-up: a key that cannot be deleted must not stop the device from
        // being forgotten half-way, with some keys gone and the state untouched.
        for cap in self.load_state().session_caps {
            if let Ok(account) = self.session_account(&cap.app_session_id) {
                if self.store.delete(&account).is_err() {
                    eprintln!("private mode: a capped session's key could not be deleted from the Keychain");
                }
            }
        }
        for account in [NEARAI_KEY, DEVICE_SECRET] {
            self.store.delete(account)?;
        }
        self.registered.store(false, Ordering::SeqCst);
        *lock(&self.unsaved_key) = None;
        lock(&self.checkouts).clear();
        // The record of private sessions belongs to the agent's store, not to
        // the device: forgetting the device must not unlock those sessions.
        // The own key stays in the Keychain, so its date and its warning stay.
        self.update_state(|old| LocalState {
            private_sessions: old.private_sessions,
            own_key_added_at: old.own_key_added_at,
            own_key_no_credits: old.own_key_no_credits,
            ..LocalState::default()
        })
        .map(|_| ())
    }
}
