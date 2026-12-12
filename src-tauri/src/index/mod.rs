//! Session index: the read-only view of `~/.omp/agent/sessions` (G §9, J Phase 1).
//!
//! Two jobs, deliberately separate:
//!   · `scan`  — derives one row per session file from its first few records
//!   · `watch` — tells the renderer when files change, so the list never goes stale
//!
//! Nothing here writes. Every path is validated against the sessions root before it is read.

pub mod follow;
pub mod scan;
pub mod watch;

pub use follow::{new_target, set_target, spawn as spawn_follower, Target};
pub use scan::{
    scan, session_config, session_detail, session_metrics, session_tail, ScanCache, ScanReport,
    SessionConfig, SessionDetail, SessionEvent, SessionMetrics, TailCache,
};
pub use watch::spawn_watcher;
