//! Owner: 연결 중계 개발.
//! Implements `SchemeHandler` (`fleet-desktop://app` static serving + `/s/<id>/api/v1/…` relay),
//! `ports::Connections`, connection registry, device storage, and bridge handlers/bootstrap keys.

mod app_scheme;
mod cookie_cipher;
mod device_storage;
mod download;
mod fs_util;
mod join;
mod registry;
mod relay;
mod shell_publisher;
mod socket_relay;
mod tls;

use std::sync::Arc;

use serde_json::{json, Value};

use crate::core::{
    bridge::{BridgeError, To},
    ctx::Ctx,
    hub::Fact,
    ports,
    types::{ConnectionInfo, ManagedConnection, ManagedTarget, Role},
    BoxFuture, Result,
};

use app_scheme::AppSchemeHandler;
use cookie_cipher::build_cookie_cipher;
use device_storage::{validate_storage_set_args, DeviceStorage};
use download::{DownloadHandlerAdapter, DownloadManager};
use join::{
    validate_add_args, validate_join_args, validate_rename_args, validate_set_closed_args,
    ConnectionJoinExecutor, ExternalLinkCoordinator,
};
use registry::{
    is_valid_connection_id, wsl_connection_key, ConnectionRegistry, RegisterManagedTarget,
    HOME_CONNECTION_ID,
};
use relay::{is_safe_opaque_token, ConnectionRelay, ManagedRelayLifecycleEvent};
use shell_publisher::{
    home_from_managed_list, publish_shell_home_once, wsl_from_managed_list, HomeShellRepublisher,
    RemoteShellPublisher,
};
use socket_relay::{
    validate_socket_ack_args, validate_socket_close_args, validate_socket_open_args,
    validate_socket_send_args, validate_socket_send_presence_args, ConnectionSocketRelay,
    SocketKind, SocketPayload,
};

const MAX_RELAY_ID_LENGTH: usize = 128;

pub struct Deps {
    pub dialogs: Arc<dyn ports::Dialogs>,
    pub managed: Arc<dyn ports::ManagedConsoles>,
    pub state: Arc<dyn ports::ShellState>,
}

struct ConnectionsImpl {
    ctx: Ctx,
    registry: Arc<ConnectionRegistry>,
    storage: Arc<DeviceStorage>,
    relay: Arc<ConnectionRelay>,
    socket_relay: Arc<ConnectionSocketRelay>,
    external_links: Arc<ExternalLinkCoordinator>,
    home_republisher: Arc<HomeShellRepublisher>,
    remote_publisher: Arc<RemoteShellPublisher>,
    downloads: Arc<DownloadManager>,
    app_version: String,
}

impl ports::Connections for ConnectionsImpl {
    fn sync_managed_targets(&self, targets: Vec<ManagedTarget>) -> Vec<(String, String)> {
        let converted: Vec<RegisterManagedTarget> = targets
            .into_iter()
            .map(|t| RegisterManagedTarget {
                managed_key: t.managed_key,
                label: t.label,
                origin: t.origin,
            })
            .collect();
        let res = self.registry.sync_managed_targets(&converted);
        for id in &res.torn_down_ids {
            ports::Connections::cancel(self, id);
        }
        res.registered
    }

    fn list(&self) -> Vec<ConnectionInfo> {
        self.registry.list_connection_info()
    }

    fn home_id(&self) -> Option<String> {
        self.registry.home_id()
    }

    fn bootstrap(&self) -> Value {
        self.registry.bootstrap_json()
    }

    fn home_ready(&self, origin: String, reason: &'static str) {
        match self.registry.register_home(&origin, None) {
            Ok(_) => {
                self.ctx
                    .log
                    .info(format!("connect home_ready registered (reason={reason})"));
                let home_repub = Arc::clone(&self.home_republisher);
                let remote_pub = Arc::clone(&self.remote_publisher);
                tauri::async_runtime::spawn(async move {
                    let _ = home_repub.note_active_origin(origin.clone()).await;
                    remote_pub.on_home_origin_changed(&origin);
                });
            }
            Err(code) => {
                self.ctx
                    .log
                    .error(format!("connect home_ready rejected: {code}"));
            }
        }
    }

    fn cancel(&self, connection_id: &str) {
        self.remote_publisher.stop_connection(connection_id);
        self.relay.cancel_connection(connection_id, None);
        self.socket_relay.close_for_connection(connection_id);
    }

    fn external_link(&self, link: String) {
        self.external_links.enqueue(link);
    }

    fn fetch(
        &self,
        connection_id: String,
        request: http::Request<bytes::Bytes>,
    ) -> BoxFuture<Result<http::Response<bytes::Bytes>>> {
        let relay = Arc::clone(&self.relay);
        Box::pin(async move { relay.authenticated_fetch(&connection_id, request).await })
    }

    fn publish_shell_home(&self, connection: ManagedConnection) -> BoxFuture<&'static str> {
        let is_home = connection.key == HOME_CONNECTION_ID || connection.key == "home";
        let home_origin = self
            .registry
            .home_origin()
            .or_else(|| is_home.then(|| connection.origin.clone()));
        let app_version = self.app_version.clone();
        let log = self.ctx.log.clone();
        Box::pin(async move {
            let Some(home_origin) = home_origin else {
                return "rejected";
            };
            publish_shell_home_once(&connection, &home_origin, &app_version, &log).await
        })
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let home_repub = Arc::clone(&self.home_republisher);
        let remote_pub = Arc::clone(&self.remote_publisher);
        let relay = Arc::clone(&self.relay);
        let socket_relay = Arc::clone(&self.socket_relay);
        let downloads = Arc::clone(&self.downloads);
        let storage = Arc::clone(&self.storage);
        let registry = Arc::clone(&self.registry);
        Box::pin(async move {
            remote_pub.dispose();
            home_repub.dispose();
            socket_relay.dispose();
            relay.dispose();
            downloads.cleanup_pending();
            storage.flush();
            registry.flush();
        })
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<Arc<dyn ports::Connections>> {
    let storage = DeviceStorage::open(ctx.env.user_data.join("desktop-device-storage.json"));
    let known_hosts_path = ctx.env.console_dir.join("remote").join("known-hosts.json");
    let cookie_cipher = build_cookie_cipher(ctx.env.packaged);
    let registry = ConnectionRegistry::open(
        Some(ctx.env.user_data.join("desktop-connections.json")),
        Some(ctx.env.user_data.join("desktop-relay-cookies.json")),
        Some(known_hosts_path),
        Some(cookie_cipher),
        deps.state.locale(),
        ctx.log.clone(),
    );

    let app_version = ctx.app.package_info().version.to_string();
    let home_republisher = HomeShellRepublisher::new(
        Arc::clone(&deps.managed),
        app_version.clone(),
        ctx.log.clone(),
    );
    let remote_publisher = RemoteShellPublisher::new(
        Arc::clone(&registry),
        app_version.clone(),
        ctx.log.clone(),
    );

    let relay = ConnectionRelay::new(
        Arc::clone(&registry),
        Arc::clone(&deps.managed),
        Arc::clone(&ctx.hub),
        ctx.log.clone(),
    );
    {
        let hr_disc = Arc::clone(&home_republisher);
        let hr_open = Arc::clone(&home_republisher);
        let hr_managed = Arc::clone(&home_republisher);
        relay.set_on_home_disconnected(Arc::new(move |origin| {
            hr_disc.on_home_relay_disconnected(&origin);
        }));
        relay.set_on_home_event_stream_opened(Arc::new(move |origin| {
            let hr = Arc::clone(&hr_open);
            tauri::async_runtime::spawn(async move {
                hr.on_home_event_stream_opened(origin).await;
            });
        }));
        relay.set_on_managed_relay_event(Arc::new(move |event| match event {
            ManagedRelayLifecycleEvent::Disconnected {
                managed_key,
                origin,
                ..
            } => {
                let key = wsl_connection_key(&managed_key);
                hr_managed.on_managed_wsl_relay_disconnected(&key, &origin);
            }
            ManagedRelayLifecycleEvent::EventStreamOpened {
                managed_key,
                origin,
                ..
            } => {
                let key = wsl_connection_key(&managed_key);
                let hr = Arc::clone(&hr_managed);
                tauri::async_runtime::spawn(async move {
                    hr.on_managed_wsl_event_stream_opened(key, origin).await;
                });
            }
        }));
    }

    let socket_relay = ConnectionSocketRelay::new(
        Arc::clone(&registry),
        Arc::clone(&relay),
        Arc::clone(&ctx.bridge),
        ctx.log.clone(),
    );
    {
        let hr_disc = Arc::clone(&home_republisher);
        let hr_open = Arc::clone(&home_republisher);
        socket_relay.set_home_events_hooks(
            Arc::new(move |origin| hr_disc.on_home_relay_disconnected(&origin)),
            Arc::new(move |origin| {
                let hr = Arc::clone(&hr_open);
                tauri::async_runtime::spawn(async move {
                    hr.on_home_event_stream_opened(origin).await;
                });
            }),
        );
        let hr_wsl_disc = Arc::clone(&home_republisher);
        let hr_wsl_open = Arc::clone(&home_republisher);
        socket_relay.set_managed_events_hooks(
            Arc::new(move |_cid, managed_key, origin| {
                let key = wsl_connection_key(&managed_key);
                hr_wsl_disc.on_managed_wsl_relay_disconnected(&key, &origin);
            }),
            Arc::new(move |_cid, managed_key, origin| {
                let key = wsl_connection_key(&managed_key);
                let hr = Arc::clone(&hr_wsl_open);
                tauri::async_runtime::spawn(async move {
                    hr.on_managed_wsl_event_stream_opened(key, origin).await;
                });
            }),
        );
    }

    let join_executor = ConnectionJoinExecutor::new(
        Arc::clone(&registry),
        Arc::clone(&relay),
        Arc::clone(&socket_relay),
        Arc::clone(&storage),
        Arc::clone(&deps.dialogs),
        Arc::clone(&ctx.bridge),
        ctx.log.clone(),
    );
    {
        let rp_join = Arc::clone(&remote_publisher);
        let rp_forget = Arc::clone(&remote_publisher);
        join_executor.set_hooks(
            Arc::new(move |id, reason| {
                let rp = Arc::clone(&rp_join);
                Box::pin(async move {
                    let _ = rp.on_joined(id, reason).await;
                })
            }),
            Arc::new(move |conn, cookie| {
                rp_forget.clear_on_forget(&conn, cookie);
            }),
        );
    }

    let external_links = ExternalLinkCoordinator::new(
        Arc::clone(&join_executor),
        Arc::clone(&ctx.bridge),
        ctx.log.clone(),
    );

    // Register scheme handler and download handler for `fleet-desktop://app`.
    let scheme = AppSchemeHandler::new(
        ctx.env.resources.join("screen"),
        Arc::clone(&relay),
        ctx.log.clone(),
    );
    ctx.host.set_scheme_handler(scheme);

    let downloads = DownloadManager::new(
        ctx.env.packaged,
        &ctx.env.user_data,
        ctx.env.resources.join("screen"),
        Arc::clone(&relay),
        ctx.log.clone(),
    );
    ctx.host
        .set_download_handler(Arc::new(DownloadHandlerAdapter(Arc::clone(&downloads))));

    // Emit `connections.changed` and announce `Fact::ConnectionsChanged` whenever projections change.
    {
        let bridge = Arc::clone(&ctx.bridge);
        let hub = Arc::clone(&ctx.hub);
        let reg = Arc::clone(&registry);
        let rp = Arc::clone(&remote_publisher);
        registry.on_change(move || {
            rp.prune_ineligible();
            bridge.emit("connections.changed", reg.changed_event_json(), To::Audience);
            hub.announce(Fact::ConnectionsChanged);
        });
    }

    // Bootstrap sections for Role::Main.
    {
        let storage_snap = Arc::clone(&storage);
        ctx.bridge
            .section(Role::Main, "storage", move |_| storage_snap.snapshot());
    }
    {
        let reg_snap = Arc::clone(&registry);
        let ext_ready = Arc::clone(&external_links);
        let managed_snap = Arc::clone(&deps.managed);
        ctx.bridge
            .section(Role::Main, "connections", move |_| {
                let ext = Arc::clone(&ext_ready);
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                    ext.mark_ready();
                });
                let mut section = reg_snap.bootstrap_json();
                if let Some(id) = managed_snap.startup_id().filter(|id| reg_snap.get(id).is_some()) {
                    section["startupId"] = id.into();
                }
                section
            });
    }

    // Bridge action: `shell.storageSet`
    {
        let storage_h = Arc::clone(&storage);
        ctx.bridge.on("shell.storageSet", move |args, _caller| {
            let storage = Arc::clone(&storage_h);
            async move {
                let entries = validate_storage_set_args(&args)?;
                Ok(storage.apply_entries(&entries))
            }
        });
    }

    // Bridge action: `connections.cancelRelay`
    {
        let relay_h = Arc::clone(&relay);
        ctx.bridge.on("connections.cancelRelay", move |args, _caller| {
            let relay = Arc::clone(&relay_h);
            async move {
                let relay_id = args
                    .as_object()
                    .and_then(|o| o.get("relayId"))
                    .and_then(Value::as_str)
                    .filter(|s| is_safe_opaque_token(s, MAX_RELAY_ID_LENGTH))
                    .ok_or(BridgeError::InvalidArgs)?;
                relay.cancel_relay(relay_id);
                Ok(json!({ "ok": true }))
            }
        });
    }

    // Bridge actions: `connections.add`, `join`, `rename`, `setClosed`, `forget`
    {
        let exec_h = Arc::clone(&join_executor);
        ctx.bridge.on("connections.add", move |args, _caller| {
            let exec = Arc::clone(&exec_h);
            async move {
                let access_link = validate_add_args(&args)?;
                Ok(exec.add(&access_link).await)
            }
        });
    }
    {
        let exec_h = Arc::clone(&join_executor);
        ctx.bridge.on("connections.join", move |args, _caller| {
            let exec = Arc::clone(&exec_h);
            async move {
                let (id, cause) = validate_join_args(&args)?;
                Ok(exec.join(&id, cause).await)
            }
        });
    }
    {
        let exec_h = Arc::clone(&join_executor);
        ctx.bridge.on("connections.rename", move |args, _caller| {
            let exec = Arc::clone(&exec_h);
            async move {
                let (id, label) = validate_rename_args(&args)?;
                exec.rename(&id, &label)
            }
        });
    }
    {
        let exec_h = Arc::clone(&join_executor);
        ctx.bridge.on("connections.setClosed", move |args, _caller| {
            let exec = Arc::clone(&exec_h);
            async move {
                let (id, closed) = validate_set_closed_args(&args)?;
                exec.set_closed(&id, closed)
            }
        });
    }
    {
        let exec_h = Arc::clone(&join_executor);
        ctx.bridge.on("connections.forget", move |args, _caller| {
            let exec = Arc::clone(&exec_h);
            async move {
                let id = args
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_connection_id(s))
                    .ok_or(BridgeError::InvalidArgs)?;
                exec.forget(id)
            }
        });
    }

    // Bridge actions: `connections.socket*`
    {
        let sock_h = Arc::clone(&socket_relay);
        ctx.bridge.on("connections.socketOpen", move |args, caller| {
            let sock = Arc::clone(&sock_h);
            async move {
                let (id, kind, fields) = validate_socket_open_args(&args)?;
                Ok(sock.socket_open(&id, kind, fields, &caller).await)
            }
        });
    }
    {
        let sock_h = Arc::clone(&socket_relay);
        ctx.bridge.on("connections.socketSend", move |args, caller| {
            let sock = Arc::clone(&sock_h);
            async move {
                let (socket_id, payload) = validate_socket_send_args(&args)?;
                Ok(sock.socket_send(&socket_id, payload, &caller.label, None))
            }
        });
    }
    {
        let sock_h = Arc::clone(&socket_relay);
        ctx.bridge.on("connections.socketSendPresence", move |args, caller| {
            let sock = Arc::clone(&sock_h);
            async move {
                let (socket_id, encoded) = validate_socket_send_presence_args(&args)?;
                if caller.role != Role::CompanionChat {
                    return Ok(json!({ "ok": false }));
                }
                Ok(sock.socket_send(
                    &socket_id,
                    SocketPayload::Text(encoded),
                    &caller.label,
                    Some(SocketKind::Events),
                ))
            }
        });
    }
    {
        let sock_h = Arc::clone(&socket_relay);
        ctx.bridge.on("connections.socketAck", move |args, caller| {
            let sock = Arc::clone(&sock_h);
            async move {
                let (socket_id, bytes) = validate_socket_ack_args(&args)?;
                Ok(sock.socket_ack(&socket_id, bytes, &caller.label))
            }
        });
    }
    {
        let sock_h = Arc::clone(&socket_relay);
        ctx.bridge.on("connections.socketClose", move |args, caller| {
            let sock = Arc::clone(&sock_h);
            async move {
                let (socket_id, code, reason) = validate_socket_close_args(&args)?;
                Ok(sock.socket_close(&socket_id, code, reason, &caller.label))
            }
        });
    }

    // Seed initial home origin if shell already resolved one before `connect::build`.
    if let Some(origin) = deps.managed.home_origin() {
        let _ = registry.register_home(&origin, None);
    }

    let connections = Arc::new(ConnectionsImpl {
        ctx: ctx.clone(),
        registry: Arc::clone(&registry),
        storage: Arc::clone(&storage),
        relay: Arc::clone(&relay),
        socket_relay: Arc::clone(&socket_relay),
        external_links: Arc::clone(&external_links),
        home_republisher: Arc::clone(&home_republisher),
        remote_publisher: Arc::clone(&remote_publisher),
        downloads: Arc::clone(&downloads),
        app_version,
    });

    // Follow Hub facts (HomeOrigin, ManagedSynced, LocaleChanged, Wake, ConnectionTornDown, DocumentGone, Quitting).
    {
        let mut rx = ctx.hub.follow();
        let conn = Arc::clone(&connections);
        let reg = Arc::clone(&registry);
        let relay_f = Arc::clone(&relay);
        let sock_f = Arc::clone(&socket_relay);
        let dl_f = Arc::clone(&downloads);
        let storage_f = Arc::clone(&storage);
        let bridge_f = Arc::clone(&ctx.bridge);
        let ext_f = Arc::clone(&external_links);
        let home_repub_f = Arc::clone(&home_republisher);
        let remote_pub_f = Arc::clone(&remote_publisher);
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(Fact::HomeOrigin(Some(origin))) => {
                        ports::Connections::home_ready(&*conn, origin, "hub");
                    }
                    Ok(Fact::HomeOrigin(None)) => {
                        home_repub_f.observe_managed_home(None).await;
                    }
                    Ok(Fact::ManagedSynced(list)) => {
                        let home_conn = home_from_managed_list(&list);
                        if let Some(ref hc) = home_conn {
                            let _ = reg.register_home(&hc.origin, None);
                            remote_pub_f.on_home_origin_changed(&hc.origin);
                        }
                        home_repub_f.observe_managed_home(home_conn).await;

                        let wsl_conns = wsl_from_managed_list(&list);
                        let proven_pairs: Vec<(String, String)> = wsl_conns
                            .iter()
                            .map(|m| (m.key.clone(), m.origin.clone()))
                            .collect();
                        let torn_down = reg.reconcile_proven_managed_origins(&proven_pairs);
                        for id in &torn_down {
                            ports::Connections::cancel(&*conn, id);
                        }
                        home_repub_f.observe_managed_wsl(wsl_conns).await;
                    }
                    Ok(Fact::LocaleChanged(locale)) => {
                        reg.set_locale(&locale);
                    }
                    Ok(Fact::Wake { reason }) => {
                        bridge_f.emit(
                            "connections.wake",
                            json!({ "reason": reason }),
                            To::Audience,
                        );
                    }
                    Ok(Fact::WakeConnection { reason, id }) => {
                        bridge_f.emit(
                            "connections.wake",
                            json!({ "reason": reason, "id": id }),
                            To::Audience,
                        );
                    }
                    Ok(Fact::ConnectionTornDown(id)) => {
                        remote_pub_f.stop_connection(&id);
                        relay_f.cancel_connection(&id, None);
                        sock_f.close_for_connection(&id);
                    }
                    Ok(Fact::DocumentGone(label)) => {
                        if label == "main" {
                            ext_f.mark_not_ready();
                        }
                        relay_f.cancel_for_label(&label);
                        sock_f.close_for_label(&label);
                    }
                    Ok(Fact::Quitting) => {
                        remote_pub_f.dispose();
                        home_repub_f.dispose();
                        sock_f.dispose();
                        relay_f.dispose();
                        dl_f.cleanup_pending();
                        storage_f.flush();
                        reg.flush();
                        break;
                    }
                    Ok(_) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    Ok(connections)
}
