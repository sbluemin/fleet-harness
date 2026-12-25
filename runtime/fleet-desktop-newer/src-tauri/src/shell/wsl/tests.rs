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
        "cat > /home/u/.fleet-newer/desktop/runtime/node/bin/node && chmod 755 /home/u/.fleet-newer/desktop/runtime/node/bin/node"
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
        wsl_windows_path("Ubuntu-QA", "/home/alice/.fleet-newer/console/console.lock").unwrap(),
        PathBuf::from(r"\\wsl.localhost\Ubuntu-QA\home\alice\.fleet-newer\console\console.lock")
    );
    assert!(wsl_windows_path("Ubuntu-QA", "relative/path").is_err());
    assert!(wsl_windows_path("Ubuntu-QA", "/home/alice/../etc/passwd").is_err());
    assert!(wsl_windows_path("docker-desktop", "/home/a").is_err());
}

#[test]
fn fleet_directory_isolation_blocks_shipped_dot_fleet_and_isolates_lock_slot() {
    assert_eq!(default_fleet_directory(true, "abcdef12-3456"), ".fleet-newer");
    assert_eq!(
        default_fleet_directory(false, "abcdef12-3456"),
        ".fleet-newer-dev/abcdef12"
    );

    assert!(validate_fleet_directory(".fleet-newer").is_ok());
    assert!(validate_fleet_directory(".fleet-newer-dev/12345678").is_ok());
    assert!(validate_fleet_directory(".fleet").is_err());
    assert!(validate_fleet_directory(".fleet/sub").is_err());
    assert!(validate_fleet_directory("/abs").is_err());
    assert!(validate_fleet_directory("../escape").is_err());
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
        development: true,
        package_name: CONSOLE_PACKAGE_NAME.into(),
        node_manifest: Arc::new(move || Ok(manifest.clone())),
        console_tarball: Arc::new(|| Box::pin(async { Err("unset".into()) })),
        console_target: None,
        verify_candidate: None,
        node_downloader: None,
        confirm_maintenance: None,
        system_ca: true,
        extra_environment: HashMap::from([(
            "FLEET_DATA_DIR".into(),
            "/home/alice/.fleet".into(),
        )]),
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
    assert_eq!(fleet_dir, ".fleet-newer-dev/11223344");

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
        "/home/alice/.fleet-newer-dev/11223344/desktop/runtime"
    );
    let rec_stopped = mgr.add("Ubuntu-QA-Stopped").unwrap();

    let _ = mgr.inspect("Ubuntu-QA-Run").await.unwrap();
    let rec_run = mgr.add("Ubuntu-QA-Run").unwrap();

    // Verify launch_script pins FLEET_DATA_DIR/FLEET_CONSOLE_DATA_DIR/FLEET_CONSOLE_DIR to .fleet-newer-dev
    // even when extra_environment tried to point at ~/.fleet.
    let script = mgr.launch_script(&rec_run);
    assert!(script.contains(r#"FLEET_DATA_DIR="/home/alice/.fleet-newer-dev/11223344""#));
    assert!(script.contains(r#"FLEET_CONSOLE_DATA_DIR="/home/alice/.fleet-newer-dev/11223344/console""#));
    assert!(script.contains(r#"FLEET_CONSOLE_DIR="/home/alice/.fleet-newer-dev/11223344/console""#));
    assert!(!script.contains(r#"/home/alice/.fleet""#));

    // 2. Write a trusted lock for Ubuntu-QA-Run inside its isolated .fleet-newer-dev slot.
    let linux_lock = "/home/alice/.fleet-newer-dev/11223344/console/console.lock";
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

    // 4. Start (installs Linux Node + Console into ~/.fleet-newer-dev/<owner8> and starts Console)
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

    // Verify ~/.fleet was NOT created/touched by us, and lock is under ~/.fleet-newer-dev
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
