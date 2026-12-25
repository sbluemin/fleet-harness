//! Windows startup Console selector (home vs registered WSL distributions).
//! Exact port of `runtime/fleet-desktop/src/windows-startup.ts`.
#![allow(dead_code)]

use std::future::Future;

use super::supervisor::HOME_CONNECTION_KEY;

pub const STARTUP_CHOICE_THIS_COMPUTER: i32 = -1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartupTarget {
    pub key: String,
    pub distro: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupChoiceReason {
    Missing,
    Failed,
}

impl StartupChoiceReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone)]
pub struct StartupChoices {
    pub distros: Vec<String>,
    pub reason: Option<StartupChoiceReason>,
}

/// Pure startup selection loop (`windows-startup.ts chooseWindowsStartup`):
/// - A saved choice is scoped to one registration key (`home` or WSL UUID), never a distro name.
/// - `-1` picks this computer, `0..distros.len()` picks a registered WSL distro, `None` cancels.
/// - A failed remembered start clears the remembered key for this pass and returns to the chooser.
pub async fn choose_windows_startup<FT, FTut, FC, FCut, FS, FSut, FR, FCl>(
    remembered: Option<String>,
    mut targets_fn: FT,
    mut choose_fn: FC,
    mut start_fn: FS,
    mut remember_fn: FR,
    closing_fn: FCl,
) -> Option<String>
where
    FT: FnMut() -> FTut,
    FTut: Future<Output = Vec<StartupTarget>>,
    FC: FnMut(StartupChoices) -> FCut,
    FCut: Future<Output = Option<i32>>,
    FS: FnMut(StartupTarget) -> FSut,
    FSut: Future<Output = Result<String, String>>,
    FR: FnMut(&str),
    FCl: Fn() -> bool,
{
    let mut key = remembered;
    if key.as_deref() == Some(HOME_CONNECTION_KEY) {
        return Some(HOME_CONNECTION_KEY.to_string());
    }
    let mut reason = key.as_ref().map(|_| StartupChoiceReason::Missing);

    while !closing_fn() {
        let targets = targets_fn().await;
        if closing_fn() {
            return None;
        }
        if targets.is_empty() {
            return reason.map(|_| HOME_CONNECTION_KEY.to_string());
        }
        let chosen = if let Some(ref wanted) = key {
            targets.iter().find(|t| &t.key == wanted).cloned()
        } else {
            None
        };
        let target = match chosen {
            Some(t) => t,
            None => {
                let choices = StartupChoices {
                    distros: targets.iter().map(|t| t.distro.clone()).collect(),
                    reason,
                };
                let index = choose_fn(choices).await?;
                if closing_fn() {
                    return None;
                }
                if index == STARTUP_CHOICE_THIS_COMPUTER {
                    remember_fn(HOME_CONNECTION_KEY);
                    return Some(HOME_CONNECTION_KEY.to_string());
                }
                let Ok(u_idx) = usize::try_from(index) else {
                    return None;
                };
                targets.get(u_idx)?.clone()
            }
        };
        let target_key = target.key.clone();
        match start_fn(target).await {
            Ok(connection_id) => {
                if closing_fn() {
                    return None;
                }
                remember_fn(&target_key);
                return Some(connection_id);
            }
            Err(_) => {
                // Failed remembered start must leave a way back without retrying automatically.
                key = None;
                reason = Some(StartupChoiceReason::Failed);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[tokio::test]
    async fn remembers_this_computer_and_handles_missing_or_failed_wsl() {
        // 1) Remembered "home" returns immediately without listing targets.
        let r1 = choose_windows_startup(
            Some("home".into()),
            || async { panic!("should not list") },
            |_| async { panic!("should not prompt") },
            |_| async { panic!("should not start") },
            |_| {},
            || false,
        )
        .await;
        assert_eq!(r1.as_deref(), Some("home"));

        // 2) Remembered WSL fails -> prompts with Failed reason -> user picks this computer (-1).
        let remembered = RefCell::new(String::new());
        let seen_reason = RefCell::new(None);
        let r2 = choose_windows_startup(
            Some("11111111-2222-3333-4444-555555555555".into()),
            || async {
                vec![StartupTarget {
                    key: "11111111-2222-3333-4444-555555555555".into(),
                    distro: "Ubuntu".into(),
                }]
            },
            |choices| {
                *seen_reason.borrow_mut() = choices.reason;
                async { Some(STARTUP_CHOICE_THIS_COMPUTER) }
            },
            |_| async { Err("start_failed".into()) },
            |k| *remembered.borrow_mut() = k.to_string(),
            || false,
        )
        .await;
        assert_eq!(r2.as_deref(), Some("home"));
        assert_eq!(*seen_reason.borrow(), Some(StartupChoiceReason::Failed));
        assert_eq!(remembered.borrow().as_str(), "home");

        // 3) No registered WSL targets + remembered missing key -> falls back to home.
        let r3 = choose_windows_startup(
            Some("11111111-2222-3333-4444-555555555555".into()),
            || async { vec![] },
            |_| async { None },
            |_| async { Err("unreachable".into()) },
            |_| {},
            || false,
        )
        .await;
        assert_eq!(r3.as_deref(), Some("home"));
    }
}
