//! Pinned TLS verification and pooled HTTP/1.1 client for upstream Console connections.
//!
//! - Remote HTTPS servers are verified strictly by peer certificate SHA-256 fingerprint
//!   inside the TLS handshake (`ServerCertVerifier`), BEFORE a single HTTP byte is sent.
//! - Zero OS proxy usage (direct TCP to host:port).
//! - Zero automatic redirect following.
//! - Up to `RELAY_MAX_SOCKETS_PER_SERVER` (12) concurrent connections per `(connection_id, origin, fingerprint)`.

use std::{
    collections::HashMap,
    net::IpAddr,
    sync::Arc,
    time::Duration,
};

use bytes::Bytes;
use http::{Request, Response};
use http_body_util::Full;
use hyper::{
    body::Incoming,
    client::conn::http1::{self, SendRequest},
};
use hyper_util::rt::TokioIo;
use parking_lot::Mutex;
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::ring,
    DigitallySignedStruct, Error as RustlsError, SignatureScheme,
};
use rustls_pki_types::{CertificateDer, ServerName, UnixTime};
use sha2::{Digest, Sha256};
use tokio::{
    net::TcpStream,
    sync::{OwnedSemaphorePermit, Semaphore},
};
use tokio_rustls::{client::TlsStream, TlsConnector};
use url::Url;

use super::registry::normalize_fingerprint;

pub const RELAY_MAX_SOCKETS_PER_SERVER: usize = 12;

#[derive(Debug, thiserror::Error)]
pub enum UpstreamError {
    #[error("relay_certificate_pin_mismatch")]
    PinMismatch,
    #[error("upstream_invalid_origin")]
    InvalidOrigin,
    #[error("upstream_aborted")]
    Aborted,
    #[error("upstream_connect: {0}")]
    Connect(String),
    #[error("upstream_http: {0}")]
    Http(String),
}

pub fn sha256_cert_fingerprint(der: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(der);
    hex::encode_upper(hasher.finalize())
}

/// Custom `ServerCertVerifier` that accepts a server certificate if and only if its
/// SHA-256 fingerprint matches `expected_fingerprint` (uppercase 64-hex).
/// Uses ring's standard TLS handshake signature verification so MITM cannot replay a cert without its private key.
#[derive(Debug)]
struct PinnedCertVerifier {
    expected_fingerprint: String,
    algs: rustls::crypto::WebPkiSupportedAlgorithms,
}

#[allow(deprecated)]
fn crypto_provider() -> Arc<rustls::crypto::CryptoProvider> {
    rustls::crypto::CryptoProvider::get_default()
        .cloned()
        .unwrap_or_else(|| Arc::new(ring::default_provider()))
}

impl PinnedCertVerifier {
    fn new(expected_fingerprint: &str) -> Self {
        Self {
            expected_fingerprint: normalize_fingerprint(expected_fingerprint),
            algs: crypto_provider().signature_verification_algorithms,
        }
    }
}

impl ServerCertVerifier for PinnedCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        let presented = sha256_cert_fingerprint(end_entity.as_ref());
        if presented == self.expected_fingerprint {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(RustlsError::General("relay_certificate_pin_mismatch".into()))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

/// Verifier used ONLY for pre-approval plain TLS fingerprint inspection (`read_presented_fingerprint`).
/// Records the peer's leaf cert SHA-256 and never sends any application bytes.
#[derive(Debug)]
struct CaptureFingerprintVerifier {
    captured: Arc<Mutex<Option<String>>>,
    algs: rustls::crypto::WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for CaptureFingerprintVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, RustlsError> {
        *self.captured.lock() = Some(sha256_cert_fingerprint(end_entity.as_ref()));
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, RustlsError> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

fn server_name_for_host(hostname: &str) -> Result<ServerName<'static>, UpstreamError> {
    let bare = hostname
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(hostname);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        Ok(ServerName::IpAddress(ip.into()))
    } else {
        ServerName::try_from(bare.to_owned()).map_err(|_| UpstreamError::InvalidOrigin)
    }
}

pub fn pinned_tls_config(expected_fingerprint: &str) -> Arc<rustls::ClientConfig> {
    let verifier = Arc::new(PinnedCertVerifier::new(expected_fingerprint));
    let mut cfg = rustls::ClientConfig::builder_with_provider(crypto_provider())
        .with_safe_default_protocol_versions()
        .expect("default TLS protocol versions")
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Arc::new(cfg)
}

pub async fn connect_pinned_tls(
    hostname: &str,
    port: u16,
    expected_fingerprint: &str,
) -> Result<TlsStream<TcpStream>, UpstreamError> {
    let tcp = TcpStream::connect((hostname, port))
        .await
        .map_err(|e| UpstreamError::Connect(e.to_string()))?;
    let _ = tcp.set_nodelay(true);
    let connector = TlsConnector::from(pinned_tls_config(expected_fingerprint));
    let server_name = server_name_for_host(hostname)?;
    connector.connect(server_name, tcp).await.map_err(|e| {
        if e.to_string().contains("relay_certificate_pin_mismatch") {
            UpstreamError::PinMismatch
        } else {
            UpstreamError::Connect(e.to_string())
        }
    })
}

/// Performs a plain TLS handshake solely to read the server's presented SHA-256 fingerprint,
/// closing the socket immediately without transmitting any HTTP bytes.
#[allow(dead_code)]
pub async fn read_presented_fingerprint(hostname: &str, port: u16, timeout: Duration) -> Option<String> {
    let captured = Arc::new(Mutex::new(None));
    let provider = crypto_provider();
    let verifier = Arc::new(CaptureFingerprintVerifier {
        captured: captured.clone(),
        algs: provider.signature_verification_algorithms,
    });
    let cfg = Arc::new(
        rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .ok()?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth(),
    );
    let connector = TlsConnector::from(cfg);
    let server_name = server_name_for_host(hostname).ok()?;
    let fut = async {
        let tcp = TcpStream::connect((hostname, port)).await.ok()?;
        let _ = tcp.set_nodelay(true);
        let _tls = connector.connect(server_name, tcp).await.ok()?;
        captured.lock().clone()
    };
    tokio::time::timeout(timeout, fut).await.ok().flatten()
}

struct ServerPool {
    connection_id: String,
    semaphore: Arc<Semaphore>,
    idle: Mutex<Vec<SendRequest<Full<Bytes>>>>,
}

impl ServerPool {
    fn new(connection_id: String) -> Arc<Self> {
        Arc::new(Self {
            connection_id,
            semaphore: Arc::new(Semaphore::new(RELAY_MAX_SOCKETS_PER_SERVER)),
            idle: Mutex::new(Vec::new()),
        })
    }

    fn take_idle(&self) -> Option<SendRequest<Full<Bytes>>> {
        let mut idle = self.idle.lock();
        while let Some(sender) = idle.pop() {
            if sender.is_ready() {
                return Some(sender);
            }
        }
        None
    }

    fn return_idle(&self, sender: SendRequest<Full<Bytes>>) {
        if !sender.is_ready() {
            return;
        }
        let mut idle = self.idle.lock();
        if idle.len() < RELAY_MAX_SOCKETS_PER_SERVER {
            idle.push(sender);
        }
    }

    fn clear_idle(&self) {
        self.idle.lock().clear();
    }
}

/// Manages per-server HTTP/1.1 keep-alive pools isolated by `(connection_id, origin, fingerprint)`.
pub struct PinnedHttpPools {
    pools: Mutex<HashMap<String, Arc<ServerPool>>>,
}

impl PinnedHttpPools {
    pub fn new() -> Self {
        Self {
            pools: Mutex::new(HashMap::new()),
        }
    }

    fn pool_for(&self, connection_id: &str, origin: &str, fingerprint: Option<&str>) -> Arc<ServerPool> {
        let key = format!("{connection_id}\0{origin}\0{}", fingerprint.unwrap_or(""));
        let mut pools = self.pools.lock();
        if let Some(existing) = pools.get(&key) {
            return existing.clone();
        }
        // Evict any stale pools for this connection_id (e.g. rotated origin or fingerprint).
        pools.retain(|_, pool| {
            if pool.connection_id == connection_id {
                pool.clear_idle();
                false
            } else {
                true
            }
        });
        let pool = ServerPool::new(connection_id.to_owned());
        pools.insert(key, pool.clone());
        pool
    }

    pub fn destroy_for_connection(&self, connection_id: &str) {
        let mut pools = self.pools.lock();
        pools.retain(|_, pool| {
            if pool.connection_id == connection_id {
                pool.clear_idle();
                false
            } else {
                true
            }
        });
    }

    pub fn destroy_all(&self) {
        let mut pools = self.pools.lock();
        for pool in pools.values() {
            pool.clear_idle();
        }
        pools.clear();
    }

    /// Sends one pooled HTTP/1.1 request (with keep-alive reuse and 12-socket per-server cap).
    /// Returns the streaming hyper `Response<Incoming>` plus a guard that releases the socket
    /// permit and returns the connection to the idle pool once the response finishes.
    pub async fn send_pooled(
        &self,
        connection_id: &str,
        origin: &str,
        expected_fingerprint: Option<&str>,
        request: Request<Full<Bytes>>,
    ) -> Result<(Response<Incoming>, PooledSenderGuard), UpstreamError> {
        let pool = self.pool_for(connection_id, origin, expected_fingerprint);
        let permit = pool
            .semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| UpstreamError::Aborted)?;

        // Try reusing an idle keep-alive connection first.
        if let Some(mut sender) = pool.take_idle() {
            if sender.ready().await.is_ok() {
                match sender.send_request(clone_full_request(&request)).await {
                    Ok(response) => {
                        return Ok((
                            response,
                            PooledSenderGuard {
                                pool: Some(pool),
                                sender: Some(sender),
                                _permit: permit,
                            },
                        ));
                    }
                    Err(err) if err.is_closed() => {
                        // Stale keep-alive socket; fall through to open a fresh one.
                    }
                    Err(err) => return Err(UpstreamError::Http(err.to_string())),
                }
            }
        }

        let mut sender = open_http1_sender(origin, expected_fingerprint).await?;
        let response = sender
            .send_request(request)
            .await
            .map_err(|e| UpstreamError::Http(e.to_string()))?;

        Ok((
            response,
            PooledSenderGuard {
                pool: Some(pool),
                sender: Some(sender),
                _permit: permit,
            },
        ))
    }
}

/// Holds the per-server concurrency permit for the lifetime of an upstream response stream,
/// and returns the HTTP/1.1 sender to the keep-alive pool when cleanly completed.
pub struct PooledSenderGuard {
    pool: Option<Arc<ServerPool>>,
    sender: Option<SendRequest<Full<Bytes>>>,
    _permit: OwnedSemaphorePermit,
}

impl PooledSenderGuard {
    /// Call when the response body has been completely consumed and keep-alive reuse is safe.
    pub fn finish_reusable(mut self) {
        if let (Some(pool), Some(sender)) = (self.pool.take(), self.sender.take()) {
            pool.return_idle(sender);
        }
    }
}

/// Opens a single non-pooled HTTP/1.1 request (used for join, tickets, and one-shot calls).
pub async fn send_single_pinned(
    origin: &str,
    expected_fingerprint: Option<&str>,
    request: Request<Full<Bytes>>,
) -> Result<Response<Incoming>, UpstreamError> {
    let mut sender = open_http1_sender(origin, expected_fingerprint).await?;
    sender
        .send_request(request)
        .await
        .map_err(|e| UpstreamError::Http(e.to_string()))
}

async fn open_http1_sender(
    origin: &str,
    expected_fingerprint: Option<&str>,
) -> Result<SendRequest<Full<Bytes>>, UpstreamError> {
    let parsed = Url::parse(origin).map_err(|_| UpstreamError::InvalidOrigin)?;
    let is_https = parsed.scheme() == "https";
    if !is_https && parsed.scheme() != "http" {
        return Err(UpstreamError::InvalidOrigin);
    }
    let raw_host = parsed.host_str().ok_or(UpstreamError::InvalidOrigin)?;
    let hostname = raw_host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(raw_host);
    let port = parsed.port_or_known_default().ok_or(UpstreamError::InvalidOrigin)?;

    if is_https {
        let fp = expected_fingerprint.ok_or(UpstreamError::PinMismatch)?;
        let tls = connect_pinned_tls(hostname, port, fp).await?;
        let (sender, conn) = http1::Builder::new()
            .handshake(TokioIo::new(tls))
            .await
            .map_err(|e| UpstreamError::Http(e.to_string()))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        Ok(sender)
    } else {
        let tcp = TcpStream::connect((hostname, port))
            .await
            .map_err(|e| UpstreamError::Connect(e.to_string()))?;
        let _ = tcp.set_nodelay(true);
        let (sender, conn) = http1::Builder::new()
            .handshake(TokioIo::new(tcp))
            .await
            .map_err(|e| UpstreamError::Http(e.to_string()))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        Ok(sender)
    }
}

fn clone_full_request(req: &Request<Full<Bytes>>) -> Request<Full<Bytes>> {
    let mut builder = Request::builder().method(req.method()).uri(req.uri());
    if let Some(headers) = builder.headers_mut() {
        *headers = req.headers().clone();
    }
    builder
        .body(req.body().clone())
        .expect("cloned request is valid")
}
