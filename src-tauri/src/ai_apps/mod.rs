//! AI apps: the catalog of known AI desktop apps, local installation detection, and
//! materializing per-app settings into hidden proxy objects.

pub mod catalog;
pub mod detect;
pub mod materialize;
pub mod fetch;
pub mod icon;
pub mod service;
pub mod commands;
pub mod launch;
