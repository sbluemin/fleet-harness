use tokio::sync::broadcast;

use super::types::{Appearance, ManagedConnection};

/// Facts one module announces and others may follow. Requests with an answer go through `ports` instead.
#[derive(Clone)]
pub enum Fact {
    /// Settled managed Consoles (45 s proof grace applied). Sent by the shell after every sync.
    ManagedSynced(Vec<ManagedConnection>),
    /// The home Console's origin changed or was proven again. Sent by the shell.
    HomeOrigin(Option<String>),
    /// Server list, label, closed state changed. Sent by connect.
    ConnectionsChanged,
    /// A managed connection was removed: drop its sockets, streams and relays.
    ConnectionTornDown(String),
    LocaleChanged(String),
    AppearanceChanged(Appearance),
    /// Page zoom factor of the main window.
    ZoomChanged(f64),
    MainWindowVisible(bool),
    /// Companion menu state changed: rebuild native menus.
    CompanionChanged,
    /// Updater state changed: rebuild native menus.
    UpdateChanged,
    PowerPaused(bool),
    OnBattery(bool),
    /// Machine woke up or network came back.
    Wake { reason: &'static str },
    /// One managed connection came back.
    WakeConnection { reason: &'static str, id: String },
    /// Home relay saw theme-world/companion appearance data change. `kind` as in connection-relay.ts.
    CompanionAppearanceInvalidated(String),
    /// A webview navigated away, crashed or closed. Everything it owned (sockets, captures) ends.
    DocumentGone(String),
    Quitting,
}

pub struct Hub {
    sender: broadcast::Sender<Fact>,
}

impl Hub {
    pub fn new() -> Self { Self { sender: broadcast::channel(1024).0 } }
    pub fn announce(&self, fact: Fact) { let _ = self.sender.send(fact); }
    pub fn follow(&self) -> broadcast::Receiver<Fact> { self.sender.subscribe() }
}
