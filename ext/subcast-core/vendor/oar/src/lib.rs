#![forbid(unsafe_code)]
#![cfg_attr(feature = "sdk", doc = include_str!("sdk.md"))]
#![cfg_attr(
    all(feature = "text", not(feature = "sdk")),
    doc = "Open Agent Runtime. See [`text`] for the restricted stdio clients."
)]
#![cfg_attr(
    all(feature = "local", not(feature = "sdk")),
    doc = "Use [`local`] for managed CLI profiles, discovery and process pooling."
)]
#![cfg_attr(
    not(feature = "text"),
    doc = "Open Agent Runtime record contracts, errors and redaction."
)]

pub mod contracts;
pub use contracts::*;
mod error;
pub use error::{Error, ModelConfirmationError, Result, RuntimeDiagnostic};
#[path = "account/providers/errors.rs"]
mod provider_errors;
pub use provider_errors::*;

#[cfg(all(feature = "text", any(feature = "local", windows, test)))]
mod executable;
#[cfg(feature = "local")]
pub mod local;
#[cfg(feature = "text")]
mod process;
mod redaction;
pub use redaction::*;
#[cfg(feature = "text")]
pub use runtimes::text;
#[cfg(all(feature = "text", not(feature = "sdk")))]
pub mod runtimes {
    mod fields;
    use fields::{identifier, key, text};
    pub mod text;
    mod wire;
}

#[cfg(feature = "sdk")]
pub mod account;
#[cfg(feature = "sdk")]
pub mod agents;
#[cfg(feature = "sdk")]
mod approvals;
#[cfg(feature = "sdk")]
pub mod catalog;
#[cfg(feature = "sdk")]
pub mod dictation;
#[cfg(feature = "sdk")]
pub mod forms;
#[cfg(feature = "sdk")]
pub mod install;
#[cfg(feature = "sdk")]
pub mod installation;
#[cfg(feature = "sdk")]
pub mod inventory;
#[cfg(feature = "sdk")]
pub mod kernel;
#[cfg(feature = "sdk")]
pub mod mcp;
#[cfg(feature = "sdk")]
pub mod models;
#[cfg(feature = "sdk")]
pub mod observe;
#[cfg(feature = "sdk")]
mod options;
#[cfg(feature = "sdk")]
pub mod orientation;
#[cfg(feature = "sdk")]
mod query;
#[cfg(feature = "sdk")]
pub mod registry;
#[cfg(feature = "sdk")]
pub mod runtimes;
#[cfg(feature = "sdk")]
pub mod session;
#[cfg(feature = "sdk")]
mod shell;
#[cfg(feature = "sdk")]
mod telemetry;
#[cfg(feature = "sdk")]
pub mod testing;
#[cfg(feature = "sdk")]
pub mod update;
#[cfg(feature = "sdk")]
pub mod voyage;

#[cfg(feature = "sdk")]
pub use self::{
    account::*,
    approvals::*,
    catalog::*,
    dictation::*,
    install::*,
    installation::*,
    inventory::*,
    kernel::*,
    mcp::*,
    models::*,
    observe::*,
    options::*,
    orientation::*,
    query::*,
    registry::*,
    runtimes::bottega::{BottegaChildProcess, BottegaRuntimeOptions, create_bottega_runtime},
    runtimes::cursor::{CursorRuntimeOptions, CursorSdk, create_cursor_runtime},
    runtimes::cybion::{CybionOptions, create_cybion_runtime},
    runtimes::durable::{DurableHarness, DurableObservation, create_pi_durable_runtime},
    runtimes::pi::{PiRuntimeOptions, create_pi_runtime},
    runtimes::stream::{SideQuestionOptions, SideQuestionResult},
    runtimes::{
        QuestionChoice, UserQuestionItem, UserQuestionPrompt, classify_failure, user_question_of,
    },
    session::*,
    shell::*,
    telemetry::{OpenStep, OpenStepObserver},
    testing::scripted_runtime,
    update::*,
    voyage::*,
};
