//! Shared kernel: frozen interfaces every module builds on. Changes go through the Commander.
#![allow(dead_code)]

pub mod bridge;
pub mod ctx;
pub mod e2e;
pub mod env;
pub mod hub;
pub mod log;
pub mod ports;
pub mod types;
pub mod utf8;
pub mod webhost;

pub type AnyError = Box<dyn std::error::Error + Send + Sync>;
pub type Result<T> = std::result::Result<T, AnyError>;
pub type BoxFuture<T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send>>;
