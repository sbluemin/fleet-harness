//! Owner: 연결 중계 개발.
//! Implements `SchemeHandler` (`fleet-desktop://app` static serving + `/s/<id>/api/v1/…` relay),
//! `ports::Connections`, connection registry, device storage, and bridge handlers/bootstrap keys.

mod app_scheme;
mod device_storage;
mod registry;
mod relay;
mod socket_relay;
mod tls;

use std::sync::Arc;

use serde_json::{json, Value};

use crate::core::{
    bridge::{BridgeError, To},
    ctx::Ctx,
    hub::Fact,
    ports,
    types::{ConnectionInfo, ManagedConnection, Role},
    BoxFuture, Result,
};

use app_scheme::AppSchemeHandler;
use device_storage::{validate_storage_set_args, DeviceStorage};
use registry::{
    is_valid_connection_id, ConnectionRegistry, RegisterManagedTarget, HOME_CONNECTION_ID,
    MAX_CONNECTION_LABEL_LENGTH,
};
use relay::{is_safe_opaque_token, ConnectionRelay};
use socket_relay::{
    validate_socket_ack_args, validate_socket_close_args, validate_socket_open_args,
    validate_socket_send_args, validate_socket_send_presence_args, ConnectionSocketRelay,
    SocketKind, SocketPayload,
};

const MAX_RELAY_ID_LENGTH: usize = 128;

pub struct Deps {
    #[allow(dead_code)]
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
}

impl ports::Connections for ConnectionsImpl {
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
            }
            Err(code) => {
                self.ctx
                    .log
                    .error(format!("connect home_ready rejected: {code}"));
            }
        }
    }

    fn cancel(&self, connection_id: &str) {
        self.relay.cancel_connection(connection_id, None);
        self.socket_relay.close_for_connection(connection_id);
    }

    fn external_link(&self, _link: String) {
        // Slice 3: external fleet:// link queue and join flow.
    }

    fn fetch(
        &self,
        connection_id: String,
        request: http::Request<bytes::Bytes>,
    ) -> BoxFuture<Result<http::Response<bytes::Bytes>>> {
        let relay = Arc::clone(&self.relay);
        Box::pin(async move { relay.authenticated_fetch(&connection_id, request).await })
    }

    fn publish_shell_home(&self, _connection: ManagedConnection) -> BoxFuture<&'static str> {
        // Slice 4: PUT /api/v1/desktop/shell publisher.
        Box::pin(async { "failed" })
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let relay = Arc::clone(&self.relay);
        let socket_relay = Arc::clone(&self.socket_relay);
        let storage = Arc::clone(&self.storage);
        let registry = Arc::clone(&self.registry);
        Box::pin(async move {
            socket_relay.dispose();
            relay.dispose();
            storage.flush();
            registry.flush();
        })
    }
}

pub fn build(ctx: &Ctx, deps: Deps) -> Result<Arc<dyn ports::Connections>> {
    let storage = DeviceStorage::open(ctx.env.user_data.join("desktop-device-storage.json"));
    let known_hosts_path = ctx.env.console_dir.join("remote").join("known-hosts.json");
    let registry = ConnectionRegistry::open(
        Some(ctx.env.user_data.join("desktop-connections.json")),
        Some(ctx.env.user_data.join("desktop-relay-cookies.json")),
        Some(known_hosts_path),
        None, // Slice 3 wires the lazy keychain/mock AES-GCM cookie cipher.
        deps.state.locale(),
        ctx.log.clone(),
    );

    let relay = ConnectionRelay::new(
        Arc::clone(&registry),
        Arc::clone(&deps.managed),
        Arc::clone(&ctx.hub),
        ctx.log.clone(),
    );

    let socket_relay = ConnectionSocketRelay::new(
        Arc::clone(&registry),
        Arc::clone(&relay),
        Arc::clone(&ctx.bridge),
        ctx.log.clone(),
    );

    // Register scheme handler for `fleet-desktop://app`.
    let scheme = AppSchemeHandler::new(
        ctx.env.resources.join("screen"),
        Arc::clone(&relay),
        ctx.log.clone(),
    );
    ctx.host.set_scheme_handler(scheme);

    // Emit `connections.changed` and announce `Fact::ConnectionsChanged` whenever projections change.
    {
        let bridge = Arc::clone(&ctx.bridge);
        let hub = Arc::clone(&ctx.hub);
        let reg = Arc::clone(&registry);
        registry.on_change(move || {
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
        ctx.bridge
            .section(Role::Main, "connections", move |_| reg_snap.bootstrap_json());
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

    // Bridge action: `connections.rename`
    {
        let reg_h = Arc::clone(&registry);
        ctx.bridge.on("connections.rename", move |args, _caller| {
            let reg = Arc::clone(&reg_h);
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                let id = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_connection_id(s))
                    .ok_or(BridgeError::InvalidArgs)?;
                let raw_label = obj
                    .get("label")
                    .and_then(Value::as_str)
                    .ok_or(BridgeError::InvalidArgs)?;
                if raw_label.bytes().any(|b| b <= 0x1f || b == 0x7f) {
                    return Err(BridgeError::InvalidArgs);
                }
                let trimmed = raw_label.trim();
                if trimmed.is_empty() || trimmed.encode_utf16().count() > MAX_CONNECTION_LABEL_LENGTH {
                    return Err(BridgeError::InvalidArgs);
                }
                reg.rename(id, trimmed);
                Ok(json!({ "ok": true }))
            }
        });
    }

    // Bridge action: `connections.setClosed`
    {
        let reg_h = Arc::clone(&registry);
        let relay_h = Arc::clone(&relay);
        let sock_h = Arc::clone(&socket_relay);
        ctx.bridge.on("connections.setClosed", move |args, _caller| {
            let reg = Arc::clone(&reg_h);
            let relay = Arc::clone(&relay_h);
            let sock = Arc::clone(&sock_h);
            async move {
                let obj = args.as_object().ok_or(BridgeError::InvalidArgs)?;
                let id = obj
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_connection_id(s))
                    .ok_or(BridgeError::InvalidArgs)?;
                if obj.get("closed").and_then(Value::as_bool) != Some(true) {
                    return Err(BridgeError::InvalidArgs);
                }
                if reg.mark_closed(id) {
                    relay.cancel_connection(id, None);
                    sock.close_for_connection(id);
                }
                Ok(json!({ "ok": true }))
            }
        });
    }

    // Bridge action: `connections.forget` (Slice 3 adds remote shell clear)
    {
        let reg_h = Arc::clone(&registry);
        let relay_h = Arc::clone(&relay);
        let sock_h = Arc::clone(&socket_relay);
        let storage_h = Arc::clone(&storage);
        let bridge_h = Arc::clone(&ctx.bridge);
        ctx.bridge.on("connections.forget", move |args, _caller| {
            let reg = Arc::clone(&reg_h);
            let relay = Arc::clone(&relay_h);
            let sock = Arc::clone(&sock_h);
            let storage = Arc::clone(&storage_h);
            let bridge = Arc::clone(&bridge_h);
            async move {
                let id = args
                    .as_object()
                    .and_then(|o| o.get("id"))
                    .and_then(Value::as_str)
                    .filter(|s| is_valid_connection_id(s))
                    .ok_or(BridgeError::InvalidArgs)?;
                if reg.forget(id).is_some() {
                    relay.cancel_connection(id, None);
                    sock.close_for_connection(id);
                    let prefix = format!("c:{id}:");
                    storage.remove_prefix(&prefix);
                    bridge.emit(
                        "shell.storagePrefixRemoved",
                        json!({ "prefix": prefix }),
                        To::Audience,
                    );
                }
                Ok(json!({ "ok": true }))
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
    });

    // Follow Hub facts (HomeOrigin, ManagedSynced, LocaleChanged, Wake, ConnectionTornDown, DocumentGone, Quitting).
    {
        let mut rx = ctx.hub.follow();
        let conn = Arc::clone(&connections);
        let reg = Arc::clone(&registry);
        let relay_f = Arc::clone(&relay);
        let sock_f = Arc::clone(&socket_relay);
        let storage_f = Arc::clone(&storage);
        let bridge_f = Arc::clone(&ctx.bridge);
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(Fact::HomeOrigin(Some(origin))) => {
                        ports::Connections::home_ready(&*conn, origin, "hub");
                    }
                    Ok(Fact::ManagedSynced(list)) => {
                        let non_home: Vec<RegisterManagedTarget> = list
                            .iter()
                            .filter(|m| m.key != HOME_CONNECTION_ID && m.key != "home")
                            .map(|m| RegisterManagedTarget {
                                managed_key: m.key.clone(),
                                label: m.key.clone(),
                                origin: Some(m.origin.clone()),
                            })
                            .collect();
                        if !non_home.is_empty() {
                            reg.sync_managed_targets(&non_home);
                        }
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
                    Ok(Fact::ConnectionTornDown(id)) => {
                        relay_f.cancel_connection(&id, None);
                        sock_f.close_for_connection(&id);
                    }
                    Ok(Fact::DocumentGone(label)) => {
                        relay_f.cancel_for_label(&label);
                        sock_f.close_for_label(&label);
                    }
                    Ok(Fact::Quitting) => {
                        sock_f.dispose();
                        relay_f.dispose();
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
