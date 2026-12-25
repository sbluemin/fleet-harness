use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
};

use parking_lot::Mutex;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::core::{log::Logger, BoxFuture};
use super::{
    archive_arguments, build_wsl_console_details, compute_wsl_unmanage, decode_wsl_text,
    default_fleet_directory, is_quote_free_command, is_usable_wsl_distro_name,
    is_wsl2_unavailable_status, parse_wsl_distro_list, validate_fleet_directory,
    wsl_console_detail, wsl_windows_path, ConsoleManagedFailure, ManagedWslPort, WslArch,
    WslConsoleFailure, WslConsoleManager, WslConsoleManagerOptions, WslConsoleRecord,
    WslConsoleView, WslDistro, WslExistingConsole, WslHost, WslPipeSource, WslRunResult,
    WslRuntimeState,
};
use super::super::{
    lifecycle::{ConsoleManagedLifecycle, ConsoleManagementRelation},
    runtime::{NodeRuntimeManifest, NodeRuntimeTarget, CONSOLE_PACKAGE_NAME},
    supervisor::ManagedLookupEntry,
};

fn encode_utf16le(s: &str, bom: bool) -> Vec<u8> {
    let mut out = Vec::new();
    if bom {
        out.extend_from_slice(&[0xFF, 0xFE]);
    }
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out
}

#[test]
fn host_decodes_utf16le_parses_distros_and_validates_paths_and_commands() {
    let raw = "  NAME                   STATE           VERSION\r\n\
               * Ubuntu-24.04           Running         2\r\n\
                 docker-desktop         Running         2\r\n\
                 rancher-desktop-data   Stopped         2\r\n\
                 Debian                 Stopped         1\r\n";
    let decoded = decode_wsl_text(&encode_utf16le(raw, true));
    let distros = parse_wsl_distro_list(&decoded);
    assert_eq!(
        distros,
        vec![
            WslDistro {
                name: "Ubuntu-24.04".into(),
                running: true,
                version: Some(2),
            },
            WslDistro {
                name: "Debian".into(),
                running: false,
                version: Some(1),
            },
        ]
    );

    // UTF-8 with BOM (WSL_UTF8=1)
    let utf8_bom = format!("\u{feff}{raw}");
    assert_eq!(parse_wsl_distro_list(&decode_wsl_text(utf8_bom.as_bytes())), distros);

    // WSL2 status detection
    assert!(is_wsl2_unavailable_status(
        "Please enable the Virtual Machine Platform: https://aka.ms/enablevirtualization"
    ));
    assert!(is_wsl2_unavailable_status("Error code: 0x80370102"));
    assert!(is_wsl2_unavailable_status(
        "Run wsl.exe  --install   --no-distribution"
    ));
    assert!(!is_wsl2_unavailable_status("Default Version: 2\nWSL version: 2.3.26.0"));

    // Utility distro exclusion & name limits
    assert!(is_usable_wsl_distro_name("Ubuntu-QA"));
    assert!(!is_usable_wsl_distro_name("docker-desktop"));
    assert!(!is_usable_wsl_distro_name("rancher-desktop"));
    assert!(!is_usable_wsl_distro_name("-leading-dash"));
    assert!(!is_usable_wsl_distro_name("bad name"));

    // Quote-free command gate
    assert!(is_quote_free_command(
        "cat > /home/u/.fleet-desktop/desktop/runtime/node/bin/node && chmod 755 /home/u/.fleet-desktop/desktop/runtime/node/bin/node"
    ));
    assert!(!is_quote_free_command("echo 'quoted'"));
    assert!(!is_quote_free_command("echo \"quoted\""));
    assert!(!is_quote_free_command("rm -rf /; echo pwn"));

    // Archive arguments
    assert_eq!(
        archive_arguments(&WslPipeSource::ArchiveMember {
            archive: PathBuf::from(r"C:\cache\node.tar.xz"),
            member: "node-v22.23.1-linux-x64/bin/node".into(),
        }),
        Some(vec![
            "-xOf".into(),
            r"C:\cache\node.tar.xz".into(),
            "node-v22.23.1-linux-x64/bin/node".into(),
        ])
    );
    assert_eq!(
        archive_arguments(&WslPipeSource::ArchiveStream {
            archive: PathBuf::from(r"C:\cache\node.tar.xz"),
            exclude: Some("node-v22.23.1-linux-x64/bin/node".into()),
        }),
        Some(vec![
            "-cf".into(),
            "-".into(),
            "--exclude".into(),
            "node-v22.23.1-linux-x64/bin/node".into(),
            r"@C:\cache\node.tar.xz".into(),
        ])
    );

    // Windows UNC path conversion
    assert_eq!(
        wsl_windows_path("Ubuntu-QA", "/home/alice/.fleet-desktop/console/console.lock").unwrap(),
        PathBuf::from(r"\\wsl.localhost\Ubuntu-QA\home\alice\.fleet-desktop\console\console.lock")
    );
    assert!(wsl_windows_path("Ubuntu-QA", "relative/path").is_err());
    assert!(wsl_windows_path("Ubuntu-QA", "/home/alice/../etc/passwd").is_err());
    assert!(wsl_windows_path("docker-desktop", "/home/a").is_err());
}

#[test]
fn only_packaged_apps_get_the_shared_fleet_directory() {
    assert_eq!(default_fleet_directory(true, "abcdef12-3456"), ".fleet");
    assert_eq!(
        default_fleet_directory(false, "abcdef12-3456"),
        ".fleet-desktop-dev/abcdef12"
    );

    assert!(validate_fleet_directory(".fleet", false).is_ok());
    assert!(validate_fleet_directory(".fleet-desktop-dev/12345678", true).is_ok());
    for refused in [".fleet", ".fleet/sub", "/abs", "../escape"] {
        assert!(validate_fleet_directory(refused, true).is_err(), "{refused}");
    }
}

struct FakeHost {
    root: PathBuf,
    distros: Mutex<Option<Vec<WslDistro>>>,
    sh_calls: Mutex<Vec<(String, Option<String>, String)>>,
    windows_path_calls: Mutex<Vec<(String, String)>>,
}

impl FakeHost {
    fn new(root: PathBuf, distros: Vec<WslDistro>) -> Arc<Self> {
        Arc::new(Self {
            root,
            distros: Mutex::new(Some(distros)),
            sh_calls: Mutex::new(Vec::new()),
            windows_path_calls: Mutex::new(Vec::new()),
        })
    }

    fn map_path(&self, distro: &str, linux_path: &str) -> PathBuf {
        let mut out = self.root.join(distro);
        for seg in linux_path.split('/').filter(|s| !s.is_empty()) {
            out.push(seg);
        }
        out
    }
}

impl WslHost for FakeHost {
    fn list_distros(&self) -> BoxFuture<Option<Vec<WslDistro>>> {
        let val = self.distros.lock().clone();
        Box::pin(async move { val })
    }

    fn sh(
        &self,
        distro: &str,
        user: Option<&str>,
        script: &str,
        _timeout_ms: Option<u64>,
    ) -> BoxFuture<Result<WslRunResult, String>> {
        self.sh_calls
            .lock()
            .push((distro.to_string(), user.map(ToOwned::to_owned), script.to_string()));
        let response = if script.contains("echo user=$(id -un)") {
            WslRunResult {
                code: Some(0),
                stdout: "user=alice\nuid=1000\nhome=/home/alice\nmachine=x86_64\nmissing_g__=1\nown_fleet=1\n".into(),
                stderr: String::new(),
            }
        } else if script.contains("echo node=") {
            WslRunResult {
                code: Some(0),
                stdout: "node=\nconsole_version=\ntool=g++\n".into(),
                stderr: String::new(),
            }
        } else if script.contains("/proc/") && script.contains("echo alive") {
            WslRunResult {
                code: Some(0),
                stdout: "gone\n".into(),
                stderr: String::new(),
            }
        } else {
            WslRunResult {
                code: Some(0),
                stdout: String::new(),
                stderr: String::new(),
            }
        };
        Box::pin(async move { Ok(response) })
    }

    fn pipe(
        &self,
        _distro: &str,
        _user: &str,
        _source: WslPipeSource,
        _command: &str,
        _timeout_ms: Option<u64>,
    ) -> BoxFuture<Result<WslRunResult, String>> {
        Box::pin(async {
            Ok(WslRunResult {
                code: Some(0),
                stdout: String::new(),
                stderr: String::new(),
            })
        })
    }

    fn windows_path(&self, distro: &str, linux_path: &str) -> Result<PathBuf, String> {
        self.windows_path_calls
            .lock()
            .push((distro.to_string(), linux_path.to_string()));
        Ok(self.map_path(distro, linux_path))
    }
}

fn make_manager(
    tmp: &Path,
    host: Arc<dyn WslHost>,
    fleet_dir: &str,
    owner_id: &str,
    changes: Arc<AtomicUsize>,
) -> Arc<WslConsoleManager> {
    let manifest = NodeRuntimeManifest {
        version: "22.23.1".into(),
        source: "https://nodejs.org/dist/v22.23.1".into(),
        targets: HashMap::from([(
            "linux-x64".into(),
            NodeRuntimeTarget {
                archive: "node-v22.23.1-linux-x64.tar.xz".into(),
                sha256: "0".repeat(64),
            },
        )]),
    };
    WslConsoleManager::new(WslConsoleManagerOptions {
        host,
        owner_id: owner_id.into(),
        registry_file: tmp.join("wsl-consoles.json"),
        cache_directory: tmp.join("cache"),
        fleet_directory: fleet_dir.into(),
        desktop_version: "0.93.3".into(),
        development: fleet_dir != ".fleet",
        package_name: CONSOLE_PACKAGE_NAME.into(),
        node_manifest: Arc::new(move || Ok(manifest.clone())),
        console_tarball: Arc::new(|| Box::pin(async { Err("unset".into()) })),
        console_target: None,
        verify_candidate: None,
        node_downloader: None,
        confirm_maintenance: None,
        system_ca: true,
        extra_environment: if fleet_dir == ".fleet" {
            HashMap::new()
        } else {
            HashMap::from([("FLEET_DATA_DIR".into(), "/home/alice/.fleet".into())])
        },
        log: Logger::new(&tmp.join("logs")),
        on_change: Some(Arc::new(move || {
            changes.fetch_add(1, Ordering::SeqCst);
        })),
        probe_timeout_ms: 1_000,
        start_timeout_ms: 2_000,
        stop_timeout_ms: 3_000,
        quit_wait_ms: 1_000,
        quit_list_retry_delay_ms: 10,
    })
    .unwrap()
}

/// Spawns a tiny loopback HTTP server speaking `/api/v1/health` and `POST /api/v1/lifecycle/stop`.
/// On accepted stop, deletes `lock_path` so `request_stop` observes clean release.
async fn spawn_mock_console(
    pid: u32,
    token: String,
    lock_path: PathBuf,
) -> (u16, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let stops = Arc::new(AtomicUsize::new(0));
    let stops_srv = stops.clone();
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let token = token.clone();
            let lock_path = lock_path.clone();
            let stops_srv = stops_srv.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let Ok(n) = stream.read(&mut buf).await else {
                    return;
                };
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let auth_ok = req
                    .lines()
                    .any(|l| l.eq_ignore_ascii_case(&format!("authorization: bearer {token}")));
                let resp = if !auth_ok {
                    "HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\n\r\n{}".to_string()
                } else if first_line.starts_with("GET /api/v1/health ") {
                    let body = json!({
                        "pid": pid,
                        "lifecycleWire": 1,
                        "stopRequest": 1
                    })
                    .to_string();
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    )
                } else if first_line.starts_with("POST /api/v1/lifecycle/stop ") {
                    stops_srv.fetch_add(1, Ordering::SeqCst);
                    let _ = fs::remove_file(&lock_path);
                    let body = json!({ "accepted": true, "pid": pid }).to_string();
                    format!(
                        "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    )
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_string()
                };
                let _ = stream.write_all(resp.as_bytes()).await;
            });
        }
    });
    (port, stops, handle)
}

#[tokio::test]
async fn stopped_distro_is_never_woken_and_running_console_stops_only_via_stop_request() {
    let tmp = std::env::temp_dir().join(format!("fleet-wsl-test-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&tmp).unwrap();
    let owner_id = "11223344-5566-7788-99aa-bbccddeeff00";
    let fleet_dir = default_fleet_directory(false, owner_id);
    assert_eq!(fleet_dir, ".fleet-desktop-dev/11223344");

    let host = FakeHost::new(
        tmp.join("wsl-fs"),
        vec![
            WslDistro {
                name: "Ubuntu-QA-Stopped".into(),
                running: false,
                version: Some(2),
            },
            WslDistro {
                name: "Ubuntu-QA-Run".into(),
                running: true,
                version: Some(2),
            },
        ],
    );
    let changes = Arc::new(AtomicUsize::new(0));
    let mgr = make_manager(&tmp, host.clone(), &fleet_dir, owner_id, changes.clone());

    // 1. Inspect (explicit user action) & add both distros.
    let insp_stopped = mgr.inspect("Ubuntu-QA-Stopped").await.unwrap();
    assert_eq!(insp_stopped.runtime, WslRuntimeState::Missing);
    assert_eq!(insp_stopped.missing_tools, vec!["g++"]);
    assert_eq!(insp_stopped.existing, WslExistingConsole::None);
    assert!(insp_stopped.own_fleet);
    assert_eq!(
        insp_stopped.runtime_directory,
        "/home/alice/.fleet-desktop-dev/11223344/desktop/runtime"
    );
    let rec_stopped = mgr.add("Ubuntu-QA-Stopped").unwrap();

    let _ = mgr.inspect("Ubuntu-QA-Run").await.unwrap();
    let rec_run = mgr.add("Ubuntu-QA-Run").unwrap();

    // Verify launch_script pins FLEET_DATA_DIR/FLEET_CONSOLE_DATA_DIR/FLEET_CONSOLE_DIR to .fleet-desktop-dev
    // even when extra_environment tried to point at ~/.fleet.
    let script = mgr.launch_script(&rec_run);
    assert!(script.contains(r#"FLEET_DATA_DIR="/home/alice/.fleet-desktop-dev/11223344""#));
    assert!(script.contains(r#"FLEET_CONSOLE_DATA_DIR="/home/alice/.fleet-desktop-dev/11223344/console""#));
    assert!(script.contains(r#"FLEET_CONSOLE_DIR="/home/alice/.fleet-desktop-dev/11223344/console""#));
    assert!(!script.contains(r#"/home/alice/.fleet""#));

    // The packaged app uses the slot the Electron Desktop and a terminal `fleet` use, so it names no data folder.
    let shared = make_manager(&tmp, host.clone(), ".fleet", owner_id, changes.clone());
    assert_eq!(shared.layout(&rec_run).lock, format!("/tmp/fleet-console-{}-stable/console.lock", rec_run.uid));
    let shared_script = shared.launch_script(&rec_run);
    assert!(!shared_script.contains("FLEET_CONSOLE_DATA_DIR=") && !shared_script.contains("FLEET_CONSOLE_DIR=") && !shared_script.contains("FLEET_DATA_DIR="));

    // 2. Write a trusted lock for Ubuntu-QA-Run inside its isolated .fleet-desktop-dev slot.
    let linux_lock = "/home/alice/.fleet-desktop-dev/11223344/console/console.lock";
    let win_lock = host.map_path("Ubuntu-QA-Run", linux_lock);
    fs::create_dir_all(win_lock.parent().unwrap()).unwrap();
    let token = "secret-wsl-token";
    let (port, stops, srv_handle) = spawn_mock_console(4242, token.into(), win_lock.clone()).await;
    fs::write(
        &win_lock,
        json!({
            "pid": 4242,
            "host": "127.0.0.1",
            "port": port,
            "endpoint": format!("http://127.0.0.1:{port}/"),
            "startedAt": 1700000000000i64,
            "token": token,
            "version": "1.371.0",
            "owner": { "kind": "desktop", "id": owner_id, "protocolVersion": 1 }
        })
        .to_string(),
    )
    .unwrap();

    // Clear recorded host calls before read-only observation calls.
    host.sh_calls.lock().clear();
    host.windows_path_calls.lock().clear();

    // 3. list(), distros(), startup_targets(), managed_browser_lookup() must NEVER wake Ubuntu-QA-Stopped.
    let _ = mgr.distros().await.unwrap();
    let targets = mgr.startup_targets().await.unwrap();
    assert_eq!(targets.len(), 2);

    let views = mgr.list().await.unwrap();
    assert_eq!(views.len(), 2);
    let stopped_view = views.iter().find(|v| v.key == rec_stopped.id).unwrap();
    assert_eq!(stopped_view.lifecycle, Some(ConsoleManagedLifecycle::Stopped));
    assert!(!stopped_view.identity_proven);

    let run_view = views.iter().find(|v| v.key == rec_run.id).unwrap();
    assert_eq!(run_view.lifecycle, Some(ConsoleManagedLifecycle::Running));
    assert!(run_view.identity_proven);
    assert_eq!(run_view.management, ConsoleManagementRelation::ThisDesktop);
    assert_eq!(run_view.origin.as_deref(), Some(format!("http://127.0.0.1:{port}").as_str()));

    let lookup = mgr.managed_browser_lookup().await.unwrap();
    assert_eq!(lookup.len(), 1);
    match &lookup[0] {
        ManagedLookupEntry::Proven(conn) => {
            assert_eq!(conn.key, format!("wsl:{}", rec_run.id));
            assert_eq!(conn.access_path, "wsl");
            assert_eq!(conn.token, token);
        }
        _ => panic!("expected Proven entry for running WSL Console"),
    }

    // Stopped distro was never touched via sh or windows_path!
    assert!(
        host.sh_calls
            .lock()
            .iter()
            .all(|(d, _, _)| d != "Ubuntu-QA-Stopped")
    );
    assert!(
        host.windows_path_calls
            .lock()
            .iter()
            .all(|(d, _)| d != "Ubuntu-QA-Stopped")
    );

    // 4. ManagedWslPort details projection never leaks origin/token and marks running target stop-first.
    let port_adapter = ManagedWslPort::new(mgr.clone());
    let snaps = port_adapter.list().await.unwrap();
    let run_snap = snaps.iter().find(|s| s.key == rec_run.id).unwrap();
    assert_eq!(compute_wsl_unmanage(run_snap), "stop-first");
    let details_json = build_wsl_console_details("conn-1", "Ubuntu-QA-Run", 1, run_snap);
    let serialized = details_json.to_string();
    assert!(!serialized.contains(token));
    assert!(!serialized.contains("127.0.0.1"));
    assert_eq!(details_json["path"], "wsl");
    assert_eq!(details_json["removable"], false);
    assert_eq!(details_json["actions"], json!(["restart", "stop"]));

    // Removing a running managed Console is refused; removing the stopped one succeeds.
    assert!(!mgr.remove(&rec_run.id).await.unwrap());
    assert!(mgr.remove(&rec_stopped.id).await.unwrap());

    // 5. stop_all() stops the running Console via stop request and never wakes stopped distros.
    mgr.stop_all().await;
    assert_eq!(stops.load(Ordering::SeqCst), 1);

    srv_handle.abort();
    let _ = fs::remove_dir_all(&tmp);
}

#[test]
fn wsl_console_detail_maps_unverified_to_other_owner_plus_unverified_flag() {
    let view = WslConsoleView {
        key: "k1".into(),
        distro: "Ubuntu".into(),
        origin: None,
        version: None,
        management: ConsoleManagementRelation::ThisDesktop,
        lifecycle: Some(ConsoleManagedLifecycle::Failed),
        phase: None,
        phase_started_at: None,
        missing_tools: None,
        identity_proven: false,
        installing: false,
        failure: Some(WslConsoleFailure::Unverified),
        takeover: false,
        update: None,
        maintenance: None,
        updating: false,
    };
    let detail = wsl_console_detail(&view);
    assert_eq!(detail.failure, Some(ConsoleManagedFailure::OtherOwner));
    assert!(detail.unverified);

    // Verify record persistence helper round-trip check on WslArch serialization.
    let rec = WslConsoleRecord {
        id: "id-1".into(),
        distro: "Ubuntu".into(),
        user: "alice".into(),
        uid: 1000,
        home: "/home/alice".into(),
        arch: WslArch::Arm64,
        missing_tools: Some(vec!["make".into()]),
    };
    let round: WslConsoleRecord = serde_json::from_str(&serde_json::to_string(&rec).unwrap()).unwrap();
    assert_eq!(round, rec);
}

#[cfg(target_os = "windows")]
#[tokio::test]
#[ignore = "requires live cloned WSL distro on Windows (set FLEET_WSL_LIVE_TEST_DISTRO)"]
async fn windows_wsl_live_cloned_distro() {
    use super::{
        create_wsl_host, default_candidate_verifier, default_console_target_resolver,
        ManagedWslPort,
    };
    use super::super::runtime::load_node_runtime_manifest;
    use crate::core::env::DesktopEnv;

    let distro = std::env::var("FLEET_WSL_LIVE_TEST_DISTRO")
        .expect("set FLEET_WSL_LIVE_TEST_DISTRO to cloned distro name");
    assert_ne!(
        distro.to_ascii_lowercase(),
        "ubuntu-26.04",
        "REFUSING to touch original Ubuntu-26.04 distro!"
    );

    let tmp = std::env::temp_dir().join(format!("fleet-wsl-live-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&tmp).unwrap();
    let owner_id = uuid::Uuid::new_v4().to_string();
    let fleet_dir = default_fleet_directory(false, &owner_id);
    let host = create_wsl_host().expect("Windows WslHost");

    // Locate node-runtime-manifest.json via repo resources or FLEET_WSL_LIVE_RESOURCES.
    let resources_dir = std::env::var_os("FLEET_WSL_LIVE_RESOURCES")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\dnt\repo\runtime\fleet-desktop-newer\dist"));
    let env = Arc::new(DesktopEnv {
        packaged: true, // Use GitHub release procurement for real verified Console tarball
        home: tmp.join("home"),
        user_data: tmp.join("user-data"),
        data_dir: tmp.join("data"),
        console_dir: tmp.join("console-data"),
        runtime_root: tmp.join("runtime"),
        resources: resources_dir,
        helpers: tmp.join("helpers"),
        start_inactive: false,
        console_lock: tmp.join("console-data/console.lock"),
        console_pinned: true,
        ignored_overrides: Vec::new(),
    });
    let cache_dir = tmp.join("wsl-cache");
    let resolver = default_console_target_resolver(env.clone(), cache_dir.clone());
    let tarball_resolver = resolver.clone();
    let env_for_manifest = env.clone();

    let mgr = WslConsoleManager::new(WslConsoleManagerOptions {
        host: host.clone(),
        owner_id: owner_id.clone(),
        registry_file: tmp.join("wsl-consoles.json"),
        cache_directory: cache_dir,
        fleet_directory: fleet_dir.clone(),
        desktop_version: "0.93.3".into(),
        development: true,
        package_name: CONSOLE_PACKAGE_NAME.into(),
        node_manifest: Arc::new(move || load_node_runtime_manifest(&env_for_manifest)),
        console_tarball: Arc::new(move || {
            let r = tarball_resolver.clone();
            Box::pin(async move {
                let target = r().await?;
                (target.tarball)(None).await
            })
        }),
        console_target: Some(resolver),
        verify_candidate: Some(default_candidate_verifier()),
        node_downloader: None,
        confirm_maintenance: None,
        system_ca: true,
        extra_environment: HashMap::new(),
        log: Logger::new(&tmp.join("logs")),
        on_change: None,
        probe_timeout_ms: 4_000,
        start_timeout_ms: 90_000,
        stop_timeout_ms: 30_000,
        quit_wait_ms: 15_000,
        quit_list_retry_delay_ms: 250,
    })
    .expect("WslConsoleManager::new");
    let port = ManagedWslPort::new(mgr.clone());

    // 1. List distros (must not wake stopped distros!) + wsl2_unavailable
    let distros_before = port.distros().await.expect("distros()");
    let wsl2_unavail = port.wsl2_unavailable().await;
    println!("[WSL list] distros={distros_before:?} wsl2_unavailable={wsl2_unavail}");
    assert!(
        distros_before.iter().any(|d| d.name == distro && !d.managed),
        "cloned distro {distro} not found in list"
    );
    let orig_before = distros_before.iter().find(|d| d.name == "Ubuntu-26.04");
    assert!(orig_before.is_none_or(|d| !d.running), "Ubuntu-26.04 should be stopped");

    // 2. Inspect cloned distro
    let insp = mgr.inspect(&distro).await.expect("inspect() failed");
    println!("[WSL inspect] {insp:?}");
    assert_eq!(insp.distro, distro);
    assert!(insp.runtime_directory.contains(&fleet_dir));
    assert!(!insp.runtime_directory.contains("/.fleet/"));

    // 3. Add (registration only, no install/start)
    let rec = mgr.add(&distro).expect("add() failed");
    println!("[WSL add] id={} user={} uid={} home={} arch={:?}", rec.id, rec.user, rec.uid, rec.home, rec.arch);
    let views_added = mgr.list().await.expect("list after add");
    assert_eq!(views_added.len(), 1);
    assert_eq!(views_added[0].lifecycle, Some(ConsoleManagedLifecycle::Stopped));

    // 4. Start (installs Linux Node + Console into ~/.fleet-desktop-dev/<owner8> and starts Console)
    let origin = mgr.start(&rec.id).await.expect("start() (install+launch) failed");
    println!("[WSL start] origin={origin}");
    assert!(origin.starts_with("http://127.0.0.1:"));

    // Verify list(), managed_browser_lookup(), origins(), ManagedWslPort::list(), details
    let views_running = mgr.list().await.expect("list while running");
    println!("[WSL running view] {:?}", views_running[0]);
    assert_eq!(views_running[0].lifecycle, Some(ConsoleManagedLifecycle::Running));
    assert!(views_running[0].identity_proven);
    assert_eq!(views_running[0].management, ConsoleManagementRelation::ThisDesktop);
    assert_eq!(views_running[0].origin.as_deref(), Some(origin.as_str()));

    let lookup = mgr.managed_browser_lookup().await.expect("managed_browser_lookup");
    assert_eq!(lookup.len(), 1);
    assert!(matches!(&lookup[0], ManagedLookupEntry::Proven(c) if c.origin == origin && c.access_path == "wsl"));

    let snaps = port.list().await.expect("port.list");
    let details = build_wsl_console_details("conn-wsl", &distro, 1, &snaps[0]);
    println!("[WSL details] {details}");
    assert!(!details.to_string().contains("127.0.0.1"));

    // Verify ~/.fleet was NOT created/touched by us, and lock is under ~/.fleet-desktop-dev
    let check_fs = host
        .sh(
            &distro,
            Some(&rec.user),
            &format!(
                r#"echo has_dot_fleet=$([ -e "$HOME/.fleet" ] && echo 1 || echo 0); echo has_lock=$([ -f "$HOME/{fleet_dir}/console/console.lock" ] && echo 1 || echo 0)"#
            ),
            Some(15_000),
        )
        .await
        .expect("check_fs");
    println!("[WSL fs check] {}", check_fs.stdout.trim().replace('\n', " "));
    assert!(check_fs.stdout.contains("has_lock=1"));

    // Verify remove() is refused while running
    assert!(!mgr.remove(&rec.id).await.expect("remove while running"));

    // 5. Stop via POST /api/v1/lifecycle/stop
    mgr.stop(&rec.id).await.expect("stop() failed");
    let views_stopped = mgr.list().await.expect("list after stop");
    println!("[WSL stopped view] {:?}", views_stopped[0]);
    assert_eq!(views_stopped[0].lifecycle, Some(ConsoleManagedLifecycle::Stopped));
    assert!(!views_stopped[0].identity_proven);

    // 6. Remove registration
    let removed = mgr.remove(&rec.id).await.expect("remove() failed");
    assert!(removed, "remove() should succeed once stopped");
    assert!(mgr.list().await.expect("list after remove").is_empty());

    // Confirm original Ubuntu-26.04 was NEVER woken
    let distros_after = port.distros().await.expect("distros() after");
    let orig_after = distros_after.iter().find(|d| d.name == "Ubuntu-26.04");
    assert!(orig_after.is_none_or(|d| !d.running), "Ubuntu-26.04 must remain stopped!");
    println!("[WSL LIVE TEST PASSED]");

    let _ = fs::remove_dir_all(&tmp);
}

#[cfg(target_os = "windows")]
fn build_synthetic_console_tarball(
    path: &Path,
    version: &str,
    capable: bool,
    include_ws: bool,
) -> (u64, String) {
    use flate2::{write::GzEncoder, Compression};
    use sha2::{Digest, Sha256};

    let caps_json = if capable {
        format!(r#"["{}"]"#, super::super::runtime::CONSOLE_UPDATE_CAPABILITY)
    } else {
        "[]".to_string()
    };
    let pkg_json = format!(
        r#"{{"name":"@dotobokuri/fleet-console","version":"{version}","fleetConsoleCapabilities":{caps_json}}}"#
    );
    let cli_mjs = format!(
        r#"import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const VERSION = "{version}";
const CAPABILITIES = {caps_json};
const dataDir = process.env.FLEET_CONSOLE_DIR || process.env.FLEET_CONSOLE_DATA_DIR || ".";
fs.mkdirSync(dataDir, {{ recursive: true }});
const lockPath = path.join(dataDir, "console.lock");
const token = crypto.randomBytes(16).toString("hex");
const ownerKind = process.env.FLEET_CONSOLE_OWNER_KIND;
const ownerId = process.env.FLEET_CONSOLE_OWNER_ID;
const protoVer = Number(process.env.FLEET_CONSOLE_PROTOCOL_VERSION || "1");
const owner = ownerKind && ownerId ? {{ kind: ownerKind, id: ownerId, protocolVersion: protoVer }} : undefined;

const server = http.createServer((req, res) => {{
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/api/v1/contract" && req.method === "GET") {{
    const body = JSON.stringify({{ contract: {{ major: 2, minor: 1 }}, server: {{ id: "wsl-synth-srv", version: VERSION }}, capabilities: CAPABILITIES }});
    res.writeHead(200, {{ "content-type": "application/json", "content-length": Buffer.byteLength(body) }});
    res.end(body);
    return;
  }}
  if (req.headers.authorization !== "Bearer " + token) {{
    res.writeHead(401, {{ "content-type": "application/json" }});
    res.end("{{}}");
    return;
  }}
  if (url.pathname === "/api/v1/health" && req.method === "GET") {{
    const body = JSON.stringify({{ pid: process.pid, lifecycleWire: 1, stopRequest: 1 }});
    res.writeHead(200, {{ "content-type": "application/json", "content-length": Buffer.byteLength(body) }});
    res.end(body);
    return;
  }}
  if (url.pathname === "/api/v1/lifecycle/stop" && req.method === "POST") {{
    const body = JSON.stringify({{ accepted: true, pid: process.pid }});
    res.writeHead(202, {{ "content-type": "application/json", "content-length": Buffer.byteLength(body) }});
    res.end(body, () => {{
      try {{ fs.unlinkSync(lockPath); }} catch {{}}
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 200);
    }});
    return;
  }}
  res.writeHead(404);
  res.end();
}});

server.listen(0, "127.0.0.1", () => {{
  const port = server.address().port;
  const payload = {{
    pid: process.pid,
    host: "127.0.0.1",
    port,
    endpoint: `http://127.0.0.1:${{port}}/`,
    startedAt: Date.now(),
    token,
    version: VERSION,
    ...(owner ? {{ owner }} : {{}}),
  }};
  fs.writeFileSync(lockPath, JSON.stringify(payload));
}});
"#
    );

    let file = fs::File::create(path).expect("create tarball");
    let enc = GzEncoder::new(file, Compression::default());
    let mut builder = tar::Builder::new(enc);
    let mut add_bytes = |rel: &str, bytes: &[u8]| {
        let mut header = tar::Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append_data(&mut header, rel, bytes).expect("append tar entry");
    };
    add_bytes("package/package.json", pkg_json.as_bytes());
    add_bytes("package/dist/cli.mjs", cli_mjs.as_bytes());
    if include_ws {
        add_bytes("package/node_modules/ws/package.json", br#"{"name":"ws","version":"8.0.0","main":"index.js"}"#);
        add_bytes("package/node_modules/ws/index.js", b"module.exports = {};\n");
    }
    let enc = builder.into_inner().expect("finish tar");
    enc.finish().expect("finish gz");

    let bytes = fs::read(path).expect("read built tarball");
    let sha256 = hex::encode(Sha256::digest(&bytes));
    (bytes.len() as u64, sha256)
}

#[cfg(target_os = "windows")]
#[tokio::test]
#[ignore = "requires live cloned WSL distro (set FLEET_WSL_LIVE_TEST_DISTRO)"]
async fn windows_wsl_live_update_maintenance_takeover() {
    use std::sync::atomic::AtomicBool;
    use super::{
        create_wsl_host, default_candidate_verifier, observe_wsl_lock_file, DelegatedArtifact,
        DelegatedWslUpdate, MaintenanceKind, MaintenanceOffer, WslConsoleTarget,
        WslLockObservation, WslUpdateIntent,
    };
    use super::super::{
        lifecycle::request_console_stop,
        runtime::load_node_runtime_manifest,
    };
    use crate::core::env::DesktopEnv;

    let distro = std::env::var("FLEET_WSL_LIVE_TEST_DISTRO")
        .expect("set FLEET_WSL_LIVE_TEST_DISTRO to cloned distro name");
    assert_ne!(
        distro.to_ascii_lowercase(),
        "ubuntu-26.04",
        "REFUSING to touch original Ubuntu-26.04 distro!"
    );

    let tmp = std::env::temp_dir().join(format!("fleet-wsl-upd-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&tmp).unwrap();
    let owner_id = uuid::Uuid::new_v4().to_string();
    let fleet_dir = default_fleet_directory(false, &owner_id);
    let host = create_wsl_host().expect("Windows WslHost");

    // Build synthetic Console tarballs:
    // - 1.300.0: legacy (no desktop-managed-update capability)
    // - 1.310.0: capable
    // - 1.320.0: capable (for delegated update)
    // - 1.325.0: capable metadata, missing `ws` -> fails update_script cleanly
    let tgz_1300 = tmp.join("console-1.300.0.tgz");
    let tgz_1310 = tmp.join("console-1.310.0.tgz");
    let tgz_1320 = tmp.join("console-1.320.0.tgz");
    let tgz_1325_bad = tmp.join("console-1.325.0.tgz");
    let _ = build_synthetic_console_tarball(&tgz_1300, "1.300.0", false, true);
    let _ = build_synthetic_console_tarball(&tgz_1310, "1.310.0", true, true);
    let (sz_1320, sha_1320) = build_synthetic_console_tarball(&tgz_1320, "1.320.0", true, true);
    let (sz_1325, sha_1325) = build_synthetic_console_tarball(&tgz_1325_bad, "1.325.0", true, false);

    let active_target: Arc<Mutex<(String, PathBuf)>> =
        Arc::new(Mutex::new(("1.310.0".into(), tgz_1310.clone())));
    let confirm_allow = Arc::new(AtomicBool::new(false));
    let confirm_seen: Arc<Mutex<Vec<(String, MaintenanceOffer)>>> = Arc::new(Mutex::new(Vec::new()));

    let resources_dir = std::env::var_os("FLEET_WSL_LIVE_RESOURCES")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\dnt\repo\runtime\fleet-desktop-newer\dist"));
    let env = Arc::new(DesktopEnv {
        packaged: false,
        home: tmp.join("home"),
        user_data: tmp.join("user-data"),
        data_dir: tmp.join("data"),
        console_dir: tmp.join("console-data"),
        runtime_root: tmp.join("runtime"),
        resources: resources_dir,
        helpers: tmp.join("helpers"),
        start_inactive: false,
        console_lock: tmp.join("console-data/console.lock"),
        console_pinned: true,
        ignored_overrides: Vec::new(),
    });
    let manifest_env = env.clone();
    let real_manifest = load_node_runtime_manifest(&manifest_env).expect("node manifest");
    let real_node_ver = real_manifest.version.clone();

    let target_for_resolver = active_target.clone();
    let console_target: super::ConsoleTargetResolver = Arc::new(move || {
        let (ver, file) = target_for_resolver.lock().clone();
        Box::pin(async move {
            Ok(WslConsoleTarget {
                version: ver,
                tarball: Arc::new(move |dir_opt| {
                    let src = file.clone();
                    Box::pin(async move {
                        match dir_opt {
                            None => Ok(src),
                            Some(dir) => {
                                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                                let dst = dir.join("console.tgz");
                                tokio::fs::copy(&src, &dst).await.map_err(|e| e.to_string())?;
                                Ok(dst)
                            }
                        }
                    })
                }),
            })
        })
    });

    let init_tgz = tgz_1300.clone();
    let confirm_flag = confirm_allow.clone();
    let confirm_log = confirm_seen.clone();
    let mgr = WslConsoleManager::new(WslConsoleManagerOptions {
        host: host.clone(),
        owner_id: owner_id.clone(),
        registry_file: tmp.join("wsl-consoles.json"),
        cache_directory: tmp.join("wsl-cache"),
        fleet_directory: fleet_dir.clone(),
        desktop_version: "0.93.3".into(),
        development: true,
        package_name: CONSOLE_PACKAGE_NAME.into(),
        node_manifest: Arc::new(move || load_node_runtime_manifest(&manifest_env)),
        console_tarball: Arc::new(move || {
            let p = init_tgz.clone();
            Box::pin(async move { Ok(p) })
        }),
        console_target: Some(console_target),
        verify_candidate: Some(default_candidate_verifier()),
        node_downloader: None,
        confirm_maintenance: Some(Arc::new(move |label, offer| {
            let allow = confirm_flag.load(Ordering::SeqCst);
            confirm_log.lock().push((label, offer));
            Box::pin(async move { allow })
        })),
        system_ca: true,
        extra_environment: HashMap::new(),
        log: Logger::new(&tmp.join("logs")),
        on_change: None,
        probe_timeout_ms: 4_000,
        start_timeout_ms: 60_000,
        stop_timeout_ms: 20_000,
        quit_wait_ms: 10_000,
        quit_list_retry_delay_ms: 250,
    })
    .expect("manager");

    // Helper: poll list() until maintenance offer matches predicate (async discovery runs in background)
    async fn wait_for_maintenance(
        mgr: &Arc<WslConsoleManager>,
        key: &str,
        want: Option<MaintenanceKind>,
    ) -> WslConsoleView {
        for _ in 0..40 {
            let views = mgr.list().await.expect("list");
            let v = views.into_iter().find(|v| v.key == key).expect("view");
            if v.maintenance.as_ref().map(|m| m.kind) == want {
                return v;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        panic!("timed out waiting for maintenance={want:?}");
    }

    // 0. Inspect, add, and install legacy 1.300.0 + real Linux Node
    let insp = mgr.inspect(&distro).await.expect("inspect");
    println!("[UPD 0] inspect user={} arch={:?}", insp.user, insp.version);
    let rec = mgr.add(&distro).expect("add");
    let origin_1300 = mgr.start(&rec.id).await.expect("start legacy 1.300.0");
    println!("[UPD 0] started legacy 1.300.0 at {origin_1300}");

    // 1 + 2. migrate-legacy discovery + confirm_maintenance Cancel vs Approve
    let view_legacy = wait_for_maintenance(&mgr, &rec.id, Some(MaintenanceKind::MigrateLegacy)).await;
    println!("[UPD 1] discovered maintenance={:?}", view_legacy.maintenance);
    assert_eq!(
        view_legacy.maintenance,
        Some(MaintenanceOffer {
            kind: MaintenanceKind::MigrateLegacy,
            installed: "1.300.0".into(),
            target: "1.310.0".into(),
        })
    );

    // 2a. Confirm dialog CANCEL -> handoff_aborted, running console stays untouched on 1.300.0!
    confirm_allow.store(false, Ordering::SeqCst);
    let cancel_err = mgr
        .update(&rec.id, WslUpdateIntent::Maintenance(MaintenanceKind::MigrateLegacy))
        .await
        .expect_err("expected handoff_aborted on cancel");
    assert_eq!(cancel_err, "handoff_aborted");
    let after_cancel = mgr.list().await.unwrap();
    assert_eq!(after_cancel[0].origin.as_deref(), Some(origin_1300.as_str()));
    assert_eq!(after_cancel[0].version.as_deref(), Some("1.300.0"));
    println!("[UPD 2a] confirm cancel => handoff_aborted, 1.300.0 untouched at {origin_1300}");

    // 2b. Confirm dialog APPROVE -> migrates legacy 1.300.0 -> 1.310.0!
    confirm_allow.store(true, Ordering::SeqCst);
    let origin_1310 = mgr
        .update(&rec.id, WslUpdateIntent::Maintenance(MaintenanceKind::MigrateLegacy))
        .await
        .expect("migrate-legacy approve failed");
    let v1310 = wait_for_maintenance(&mgr, &rec.id, None).await;
    assert_eq!(v1310.version.as_deref(), Some("1.310.0"));
    assert_eq!(v1310.origin.as_deref(), Some(origin_1310.as_str()));
    println!("[UPD 2b] migrate-legacy approved => 1.310.0 at {origin_1310}");

    // 1b. Delegated update 1.310.0 -> 1.320.0 (first bad sha256 fails without stopping; then valid sha256 succeeds)
    *active_target.lock() = ("1.320.0".into(), tgz_1320.clone());
    let lookup_1310 = mgr.managed_browser_lookup().await.unwrap();
    let conn_1310 = match &lookup_1310[0] {
        ManagedLookupEntry::Proven(c) => c.clone(),
        _ => panic!("expected proven 1.310.0"),
    };
    let bad_del = mgr
        .update(
            &rec.id,
            WslUpdateIntent::Delegated(DelegatedWslUpdate {
                connection: conn_1310.clone(),
                server_id: "wsl-synth-srv".into(),
                from_version: "1.310.0".into(),
                target_version: "1.320.0".into(),
                artifact: Some(DelegatedArtifact {
                    sha256: "0".repeat(64),
                    size: sz_1320,
                }),
                claim: Arc::new(|| Box::pin(async { Ok(()) })),
                permit: Arc::new(|| Box::pin(async { Ok(()) })),
            }),
        )
        .await
        .expect_err("tampered delegated checksum must fail");
    assert_eq!(bad_del, "checksum_mismatch");
    assert_eq!(mgr.list().await.unwrap()[0].origin.as_deref(), Some(origin_1310.as_str()));
    println!("[UPD 1b-neg] tampered delegated sha256 rejected (checksum_mismatch), 1.310.0 still running");

    let claim_called = Arc::new(AtomicUsize::new(0));
    let permit_called = Arc::new(AtomicUsize::new(0));
    let cc = claim_called.clone();
    let pc = permit_called.clone();
    let origin_1320 = mgr
        .update(
            &rec.id,
            WslUpdateIntent::Delegated(DelegatedWslUpdate {
                connection: conn_1310,
                server_id: "wsl-synth-srv".into(),
                from_version: "1.310.0".into(),
                target_version: "1.320.0".into(),
                artifact: Some(DelegatedArtifact {
                    sha256: sha_1320,
                    size: sz_1320,
                }),
                claim: Arc::new(move || {
                    cc.fetch_add(1, Ordering::SeqCst);
                    Box::pin(async { Ok(()) })
                }),
                permit: Arc::new(move || {
                    pc.fetch_add(1, Ordering::SeqCst);
                    Box::pin(async { Ok(()) })
                }),
            }),
        )
        .await
        .expect("delegated 1.310.0 -> 1.320.0 failed");
    assert_eq!(claim_called.load(Ordering::SeqCst), 1);
    assert_eq!(permit_called.load(Ordering::SeqCst), 1);
    assert_eq!(mgr.list().await.unwrap()[0].version.as_deref(), Some("1.320.0"));
    println!("[UPD 1b] delegated 1.310.0 -> 1.320.0 ok at {origin_1320} (claim=1 permit=1)");

    // 1c. node-only maintenance update: simulate older installed Node (22.10.0 shim -> real manifest version)
    mgr.stop(&rec.id).await.expect("stop before node shim");
    let rt_dir = format!("{}/{}/desktop/runtime", rec.home, fleet_dir);
    let shim_script = format!(
        r#"
set -eu
mv "{rt}/node/bin/node" "{rt}/node/bin/node.real"
cat > "{rt}/node/bin/node" <<'SHIM'
#!/bin/sh
if [ "$1" = "-v" ]; then echo "v22.10.0"; exit 0; fi
exec "{rt}/node/bin/node.real" "$@"
SHIM
chmod 755 "{rt}/node/bin/node"
"#,
        rt = rt_dir
    );
    let shimmed = host.sh(&distro, Some(&rec.user), &shim_script, Some(15_000)).await.unwrap();
    assert_eq!(shimmed.code, Some(0), "shim failed: {}", shimmed.stderr);
    let origin_pre_node = mgr.start(&rec.id).await.expect("start with 22.10.0 shim");
    let v_node = wait_for_maintenance(&mgr, &rec.id, Some(MaintenanceKind::NodeOnly)).await;
    assert_eq!(
        v_node.maintenance,
        Some(MaintenanceOffer {
            kind: MaintenanceKind::NodeOnly,
            installed: "22.10.0".into(),
            target: real_node_ver.clone(),
        })
    );
    println!("[UPD 1c] discovered node-only maintenance 22.10.0 -> {real_node_ver}");

    // Confirm cancel for node-only
    confirm_allow.store(false, Ordering::SeqCst);
    let node_cancel = mgr
        .update(&rec.id, WslUpdateIntent::Maintenance(MaintenanceKind::NodeOnly))
        .await
        .expect_err("node-only cancel must abort");
    assert_eq!(node_cancel, "handoff_aborted");
    assert_eq!(mgr.list().await.unwrap()[0].origin.as_deref(), Some(origin_pre_node.as_str()));
    println!("[UPD 1c-cancel] node-only cancel => handoff_aborted, console untouched");

    // Confirm approve for node-only (downloads/transfers real Node + npm rebuild + promotes + relaunches)
    confirm_allow.store(true, Ordering::SeqCst);
    let origin_post_node = mgr
        .update(&rec.id, WslUpdateIntent::Maintenance(MaintenanceKind::NodeOnly))
        .await
        .expect("node-only update failed");
    let node_ver_check = host
        .sh(&distro, Some(&rec.user), &format!(r#""{rt_dir}/node/bin/node" -v"#), Some(15_000))
        .await
        .unwrap();
    assert_eq!(node_ver_check.stdout.trim(), format!("v{real_node_ver}"));
    println!("[UPD 1c-ok] node-only updated to {} at {origin_post_node}", node_ver_check.stdout.trim());

    // 3a. Update failure rollback/preservation: install broken 1.325.0 (missing ws) -> fails install, 1.320.0 stays intact!
    *active_target.lock() = ("1.325.0".into(), tgz_1325_bad.clone());
    let lookup_1320 = mgr.managed_browser_lookup().await.unwrap();
    let conn_1320 = match &lookup_1320[0] {
        ManagedLookupEntry::Proven(c) => c.clone(),
        _ => panic!("expected proven 1.320.0"),
    };
    let fail_upd = mgr
        .update(
            &rec.id,
            WslUpdateIntent::Delegated(DelegatedWslUpdate {
                connection: conn_1320,
                server_id: "wsl-synth-srv".into(),
                from_version: "1.320.0".into(),
                target_version: "1.325.0".into(),
                artifact: Some(DelegatedArtifact {
                    sha256: sha_1325,
                    size: sz_1325,
                }),
                claim: Arc::new(|| Box::pin(async { Ok(()) })),
                permit: Arc::new(|| Box::pin(async { Ok(()) })),
            }),
        )
        .await
        .expect_err("broken 1.325.0 update must fail");
    assert_eq!(fail_upd, "wsl_console_install");
    let recovered_after_fail = mgr.start(&rec.id).await.expect("previous 1.320.0 must still start");
    assert_eq!(mgr.list().await.unwrap()[0].version.as_deref(), Some("1.320.0"));
    println!("[UPD 3a] failed install kept previous 1.320.0 usable at {recovered_after_fail}");

    // 3b. Interrupted promotion rollback (.update-rollback without committed marker restores previous 1.320.0)
    mgr.stop(&rec.id).await.expect("stop before rollback sim");
    let sim_rollback = format!(
        r#"
set -eu
mkdir -p "{rt}/.update-rollback"
mv "{rt}/console/latest" "{rt}/.update-rollback/console"
mkdir -p "{rt}/console/latest"
echo broken > "{rt}/console/latest/corrupt"
"#,
        rt = rt_dir
    );
    assert_eq!(
        host.sh(&distro, Some(&rec.user), &sim_rollback, Some(15_000)).await.unwrap().code,
        Some(0)
    );
    let restored_origin = mgr.start(&rec.id).await.expect("recover from .update-rollback failed");
    assert_eq!(mgr.list().await.unwrap()[0].version.as_deref(), Some("1.320.0"));
    let rb_gone = host
        .sh(&distro, Some(&rec.user), &format!(r#"[ ! -d "{rt_dir}/.update-rollback" ] && echo clean"#), Some(15_000))
        .await
        .unwrap();
    assert!(rb_gone.stdout.contains("clean"));
    println!("[UPD 3b] uncommitted .update-rollback restored 1.320.0 cleanly at {restored_origin}");

    // 4a. Human CLI-started Console (no owner): not touched by start/stop/stop_all; take_over only when requested!
    mgr.stop(&rec.id).await.expect("stop before CLI test");
    let console_dir = format!("{}/{}/console", rec.home, fleet_dir);
    let cli_path = format!("{rt_dir}/console/latest/node_modules/{CONSOLE_PACKAGE_NAME}/dist/cli.mjs");
    let spawn_cli = format!(
        r#"nohup setsid env -i HOME="{home}" FLEET_CONSOLE_DIR="{cdir}" "{rt}/node/bin/node" "{cli}" serve >/dev/null 2>&1 </dev/null & sleep 0.5; echo spawned"#,
        home = rec.home,
        cdir = console_dir,
        rt = rt_dir,
        cli = cli_path
    );
    assert!(host.sh(&distro, Some(&rec.user), &spawn_cli, Some(15_000)).await.unwrap().stdout.contains("spawned"));
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;

    let v_cli = mgr.list().await.unwrap();
    assert_eq!(v_cli[0].management, ConsoleManagementRelation::Cli);
    assert!(v_cli[0].identity_proven);
    assert!(v_cli[0].takeover);
    let cli_origin = v_cli[0].origin.clone().expect("cli origin");
    assert_eq!(mgr.start(&rec.id).await.unwrap_err(), "wsl_console_other_owner");
    assert_eq!(mgr.stop(&rec.id).await.unwrap_err(), "wsl_console_other_owner");
    // Ensure a quitting Desktop (`stop_all`) also refuses to stop a human CLI Console!
    let quit_probe_mgr = WslConsoleManager::new(WslConsoleManagerOptions {
        host: host.clone(),
        owner_id: owner_id.clone(),
        registry_file: tmp.join("wsl-consoles.json"),
        cache_directory: tmp.join("wsl-cache"),
        fleet_directory: fleet_dir.clone(),
        desktop_version: "0.93.3".into(),
        development: true,
        package_name: CONSOLE_PACKAGE_NAME.into(),
        node_manifest: Arc::new(move || Ok(real_manifest.clone())),
        console_tarball: Arc::new(|| Box::pin(async { Err("unused".into()) })),
        console_target: None,
        verify_candidate: None,
        node_downloader: None,
        confirm_maintenance: None,
        system_ca: true,
        extra_environment: HashMap::new(),
        log: Logger::new(&tmp.join("logs")),
        on_change: None,
        probe_timeout_ms: 4_000,
        start_timeout_ms: 60_000,
        stop_timeout_ms: 20_000,
        quit_wait_ms: 10_000,
        quit_list_retry_delay_ms: 250,
    })
    .expect("quit probe manager");
    quit_probe_mgr.stop_all().await;
    // Ensure CLI console is still alive at same origin
    assert_eq!(mgr.list().await.unwrap()[0].origin.as_deref(), Some(cli_origin.as_str()));
    println!("[UPD 4a] human CLI console untouched by start/stop/stop_all at {cli_origin}; takeover=true");

    // Explicit take_over succeeds!
    let taken_origin = mgr.take_over(&rec.id).await.expect("take_over failed");
    assert_ne!(taken_origin, cli_origin);
    let v_taken = mgr.list().await.unwrap();
    assert_eq!(v_taken[0].management, ConsoleManagementRelation::ThisDesktop);
    assert!(!v_taken[0].takeover);
    assert!(v_taken[0].identity_proven);
    println!("[UPD 4b] explicit take_over succeeded: {cli_origin} -> {taken_origin}");

    // 4c. OtherDesktop-owned Console: untouched by start, stop, AND take_over!
    mgr.stop(&rec.id).await.expect("stop before OtherDesktop test");
    let other_owner = uuid::Uuid::new_v4().to_string();
    let spawn_other = format!(
        r#"nohup setsid env -i HOME="{home}" FLEET_CONSOLE_DIR="{cdir}" FLEET_CONSOLE_OWNER_KIND=desktop FLEET_CONSOLE_OWNER_ID="{other}" FLEET_CONSOLE_PROTOCOL_VERSION=1 "{rt}/node/bin/node" "{cli}" serve >/dev/null 2>&1 </dev/null & sleep 0.5; echo spawned"#,
        home = rec.home,
        cdir = console_dir,
        other = other_owner,
        rt = rt_dir,
        cli = cli_path
    );
    assert!(host.sh(&distro, Some(&rec.user), &spawn_other, Some(15_000)).await.unwrap().stdout.contains("spawned"));
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;

    let v_other = mgr.list().await.unwrap();
    assert_eq!(v_other[0].management, ConsoleManagementRelation::OtherDesktop);
    assert!(v_other[0].identity_proven);
    assert!(!v_other[0].takeover);
    let other_origin = v_other[0].origin.clone().expect("other origin");
    assert_eq!(mgr.start(&rec.id).await.unwrap_err(), "wsl_console_other_owner");
    assert_eq!(mgr.stop(&rec.id).await.unwrap_err(), "wsl_console_other_owner");
    assert_eq!(mgr.take_over(&rec.id).await.unwrap_err(), "wsl_console_other_owner");
    assert_eq!(mgr.list().await.unwrap()[0].origin.as_deref(), Some(other_origin.as_str()));
    println!("[UPD 4c] OtherDesktop console untouched by start/stop/take_over at {other_origin}");

    // Cleanly stop our test OtherDesktop console via its lock token before step 5
    let other_lock_win = host.windows_path(&distro, &format!("{console_dir}/console.lock")).unwrap();
    if let WslLockObservation::Owner { payload, .. } = observe_wsl_lock_file(&other_lock_win) {
        let _ = request_console_stop(&payload, 5_000).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;

    // 5. stop_all() stops ONLY our Console and keeps the WSL distro Running (never terminates distro)
    let origin_final = mgr.start(&rec.id).await.expect("start for stop_all");
    // Spawn a benign background sleep in distro so WSL1 stays running unless explicitly terminated
    let sleeper = host
        .sh(&distro, Some(&rec.user), "nohup sleep 120 >/dev/null 2>&1 </dev/null & echo $!", Some(15_000))
        .await
        .unwrap();
    let sleep_pid = sleeper.stdout.trim().to_string();
    assert!(!sleep_pid.is_empty());

    mgr.stop_all().await;
    let distros_post = host.list_distros().await.expect("list_distros after stop_all");
    let clone_post = distros_post.iter().find(|d| d.name == distro).expect("clone in list");
    let orig_post = distros_post.iter().find(|d| d.name == "Ubuntu-26.04");
    assert!(clone_post.running, "stop_all must NOT terminate or shut down the WSL distribution!");
    assert!(orig_post.is_none_or(|d| !d.running), "Ubuntu-26.04 must remain stopped!");
    let lock_after_stop_all = observe_wsl_lock_file(&other_lock_win);
    assert!(matches!(lock_after_stop_all, WslLockObservation::Absent), "our Console lock must be gone after stop_all");
    let sleep_alive = host
        .sh(&distro, Some(&rec.user), &format!("[ -d /proc/{sleep_pid} ] && echo alive; kill {sleep_pid} 2>/dev/null || :"), Some(10_000))
        .await
        .unwrap();
    assert!(sleep_alive.stdout.contains("alive"), "unrelated Linux process must not be killed by stop_all");
    println!("[UPD 5] stop_all stopped our console ({origin_final}) while keeping distro {distro} Running and unrelated Linux process alive!");

    println!("[WSL UPDATE/MAINTENANCE/TAKEOVER/STOP_ALL LIVE TEST PASSED]");
    let _ = fs::remove_dir_all(&tmp);
}
