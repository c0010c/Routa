//! Structured backend error contract for WebView IPC commands and polled status snapshots.
//!
//! Per architectural ruling:
//! - Backend never formats multi-language natural sentences for WebView surfaces;
//! - Backend emits strongly-typed `ErrorCode` + interpolation `params` + raw diagnostic `detail`;
//! - `BackendError` intentionally excludes UI recovery workflow arrays (`actions`).

use std::collections::BTreeMap;
use std::fmt;

use routa_procsvc_proto::ExePathProblem;
use serde::{Deserialize, Serialize};

use crate::model::ValidationError;

macro_rules! define_error_codes {
    ($($variant:ident),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
        pub enum ErrorCode {
            $($variant,)+
        }

        impl ErrorCode {
            pub const ALL: &'static [Self] = &[
                $(Self::$variant,)+
            ];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => stringify!($variant),)+
                }
            }
        }
    };
}

define_error_codes! {
    // General & validation
    ValidationFailed,
    OperationFailed,
    MultipleErrors,
    UserCancelled,
    ShuttingDown,
    UnsupportedOnPlatform,

    // Proxy YAML / share link / OS open helpers
    YamlParseFailed,
    NoNodesFound,
    SingleNodeExpected,
    NodeMustBeMapping,
    NodeMissingField,
    NoShareLinkFound,
    UnrecognizedShareLink,
    OpenLogDirFailed,
    InvalidTailscaleLoginUrl,
    OpenBrowserFailed,
    ReadCoreLogFailed,

    // Desktop / preferences / system proxy / TUN
    ApplyPartialListeners,
    ApplyFailed,
    CoreNotRunningDeferred,
    UiPrefsReadFailed,
    UiPrefsWriteFailed,
    NoAvailableSystemProxyPort,
    InvalidPortRange,
    SystemProxyEntryMissing,
    SystemProxyWindowsOnly,
    SystemProxyApplyFailed,
    DefaultProxyServiceNotReady,
    NodeStaleSelectAgain,
    SelectDefaultListenerFirst,
    DefaultProxyUnconfigured,
    DefaultListenerDeleted,
    EnableDefaultListenerFirst,
    DefaultListenerNotEffective,
    SystemProxyRequiresMixed,
    SystemProxyRequiresLocalIpv4,
    TunUnsupportedOnPlatform,
    TunRequiresServiceInstall,
    TunRequiresRunningService,
    TunWaitingAdapter,
    TunSelectDefaultExit,
    TunAdapterNotReady,
    TunServiceNotHostingCore,
    TunExitUnavailable,
    TunApplyFailed,
    TunRouteConflict,
    TunRouteCheckFailed,

    // Core / runtime / persistence / subscriptions / Tailscale
    CoreNotRunning,
    CoreStartFailed,
    CoreReloadFailed,
    CoreWaitingPortRelease,
    ControllerPortBusy,
    CorePortListenTimeout,
    CoreReadyTimeout,
    ProxyConfigUpdatedRetry,
    StoreFileUnreadableSkipped,
    StoreFileBackedUpReset,
    StoreFileBackupFailedReadonly,
    StoreSaveModelFailed,
    StoreSaveTrafficFailed,
    SubscriptionUrlInvalid,
    SubscriptionUrlHttpOnly,
    SubscriptionUrlDuplicate,
    SubscriptionDownloadFirst,
    SubscriptionNotFound,
    SubscriptionUrlChangedDiscarded,
    SubscriptionEmptyNodes,
    SubscriptionUnrecognizedContent,
    SubscriptionCoreRejected,
    SubscriptionTooLarge,
    SubscriptionHttpFailed,
    SubscriptionDirectAndProxyFailed,
    TailscaleNotInstalled,
    TailscaleNotResponding,
    TailscaleRunFailed,
    TailscaleParseFailed,
    TailscaleDisconnected,

    // Process routing / service elevation / rule & guard status
    RuleNotFound,
    NodeSwitchUnconfirmedReverted,
    RuleSaveUnconfirmedReverted,
    RuleEnableUnconfirmedReverted,
    RuleDisableUnconfirmedReverted,
    AppRoutingUnconfirmedReverted,
    AppDisableUnconfirmedReverted,
    AppConfigUnconfirmedReverted,
    RuleUnconfirmedRetry,
    ComponentOwnedByOtherUser,
    ComponentError,
    ComponentStartFailed,
    ServiceHelperMissing,
    BundledCoreMissing,
    ServiceCommandBadArgs,
    ServiceCommandAdminRequired,
    ServiceCommandFailed,
    ServiceCommandExited,
    ServiceElevateFailed,
    ServiceUnsupportedOnPlatform,
    ServiceOperationInProgress,
    ServiceSyncTaskNotStarted,
    ServiceSyncTaskStopped,
    ServiceSyncPauseTimeout,
    ServiceModeSwitchUnconfirmed,
    ServiceUnreachableManualRetry,
    ServiceAttachFailed,
    ServiceConnectionLost,
    ServiceNotResponding,
    ServiceBusy,
    ServiceConnectFailed,
    ServiceIdentityVerifyFailed,
    ServiceProtocolError,
    ExitDisableUnconfirmed,
    ExitDisableServiceStopped,
    ExitDisableServiceNeedsUpdate,
    ExitDisableOwnedByOtherUser,
    ExitDisableComponentError,
    RuleApplyUnknownRetry,
    RuleApplyReplyInvalidRetry,
    RuleWaitingForTun,
    RuleWaitingForManagedTun,
    RuleWaitingForConfirm,
    RuleWaitingForAppConfig,
    RuleOutboundInterfaceUnavailable,
    RuleNodeOrInterfaceUnavailable,
    RuleServiceUnreachable,
    RuleApplyFailedRetry,
    RuleGuardStateUnconfirmed,
    RuleWaitingForPath,
    RulePartialPathMismatch,
    RuleNoBlockablePath,
    RuleTunNotReadyBlocked,
    GuardPartialPathsUnlearned,
    GuardServiceNotInstalled,
    GuardServiceNeedsUpdate,
    GuardServiceOwnedByOther,
    GuardServiceStopped,
    GuardWaitingConfirmation,

    // AI Apps & Updater
    AppNotFound,
    AppNotInstalledOrUnbound,
    AppDetectFailed,
    AppLaunchFailed,
    AppInvalidDownloadUrl,
    AppNameEmpty,
    AppProcessesEmpty,
    AppInvalidProcess,
    AppSourceRuleChanged,
    AppTailscaleInterfaceMismatch,
    AppSaveConfigFailed,
    AppSelectNodeFirst,
    AppRuleRemoved,
    AppExitUnavailable,
    OpenFilePickerFailed,
    PickFileFailed,
    UpdateNoneReady,
    UpdateVerifyFailedDeleted,
    UpdateMissingPubkey,
    UpdateInitFailed,
    UpdateCheckFailed,
    UpdateDownloadFailed,
    UpdateVerifyFailed,
    UpdateSaveFailed,
    UpdatePrepareInstallerFailed,
    UpdateNotifyServiceFailed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(from = "BackendErrorWire")]
pub struct BackendError {
    pub code: ErrorCode,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub params: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub validation: Vec<ValidationError>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exe_problem: Option<ExePathProblem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub causes: Vec<BackendError>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum BackendErrorWire {
    Legacy(String),
    Structured {
        code: ErrorCode,
        #[serde(default)]
        params: BTreeMap<String, String>,
        #[serde(default)]
        detail: Option<String>,
        #[serde(default)]
        validation: Vec<ValidationError>,
        #[serde(default)]
        exe_problem: Option<ExePathProblem>,
        #[serde(default)]
        causes: Vec<BackendError>,
    },
}

impl From<BackendErrorWire> for BackendError {
    fn from(wire: BackendErrorWire) -> Self {
        match wire {
            BackendErrorWire::Legacy(s) => Self::detail(ErrorCode::OperationFailed, s),
            BackendErrorWire::Structured {
                code,
                params,
                detail,
                validation,
                exe_problem,
                causes,
            } => Self {
                code,
                params,
                detail,
                validation,
                exe_problem,
                causes,
            },
        }
    }
}

impl BackendError {
    pub fn new(code: ErrorCode) -> Self {
        Self {
            code,
            params: BTreeMap::new(),
            detail: None,
            validation: Vec::new(),
            exe_problem: None,
            causes: Vec::new(),
        }
    }

    pub fn detail(code: ErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            params: BTreeMap::new(),
            detail: Some(detail.into()),
            validation: Vec::new(),
            exe_problem: None,
            causes: Vec::new(),
        }
    }

    pub fn cause(code: ErrorCode, cause: BackendError) -> Self {
        Self {
            code,
            params: BTreeMap::new(),
            detail: None,
            validation: Vec::new(),
            exe_problem: None,
            causes: vec![cause],
        }
    }

    pub fn join(mut errors: Vec<BackendError>) -> Option<Self> {
        match errors.len() {
            0 => None,
            1 => errors.pop(),
            _ => Some(Self {
                code: ErrorCode::MultipleErrors,
                params: BTreeMap::new(),
                detail: None,
                validation: Vec::new(),
                exe_problem: None,
                causes: errors,
            }),
        }
    }

    pub fn params<K, V, I>(code: ErrorCode, params: I) -> Self
    where
        K: Into<String>,
        V: Into<String>,
        I: IntoIterator<Item = (K, V)>,
    {
        Self {
            code,
            params: params.into_iter().map(|(k, v)| (k.into(), v.into())).collect(),
            detail: None,
            validation: Vec::new(),
            exe_problem: None,
            causes: Vec::new(),
        }
    }

    pub fn params_detail<K, V, I>(code: ErrorCode, params: I, detail: impl Into<String>) -> Self
    where
        K: Into<String>,
        V: Into<String>,
        I: IntoIterator<Item = (K, V)>,
    {
        Self {
            code,
            params: params.into_iter().map(|(k, v)| (k.into(), v.into())).collect(),
            detail: Some(detail.into()),
            validation: Vec::new(),
            exe_problem: None,
            causes: Vec::new(),
        }
    }

    pub fn validation(errors: Vec<ValidationError>) -> Self {
        Self {
            code: ErrorCode::ValidationFailed,
            params: BTreeMap::new(),
            detail: None,
            validation: errors,
            exe_problem: None,
            causes: Vec::new(),
        }
    }

    pub fn invalid_app_process(process: impl Into<String>, problem: ExePathProblem) -> Self {
        Self {
            code: ErrorCode::AppInvalidProcess,
            params: BTreeMap::from([("process".into(), process.into())]),
            detail: None,
            validation: Vec::new(),
            exe_problem: Some(problem),
            causes: Vec::new(),
        }
    }
}

impl From<ErrorCode> for BackendError {
    fn from(code: ErrorCode) -> Self {
        Self::new(code)
    }
}

impl fmt::Display for BackendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.code.as_str())?;
        if !self.params.is_empty() {
            write!(f, " {:?}", self.params)?;
        }
        if let Some(detail) = &self.detail {
            write!(f, ": {detail}")?;
        }
        if let Some(problem) = &self.exe_problem {
            write!(f, " ({problem})")?;
        }
        if !self.validation.is_empty() {
            write!(f, " ({} validation errors)", self.validation.len())?;
        }
        if !self.causes.is_empty() {
            write!(f, " [")?;
            for (idx, c) in self.causes.iter().enumerate() {
                if idx > 0 {
                    write!(f, "; ")?;
                }
                write!(f, "{c}")?;
            }
            write!(f, "]")?;
        }
        Ok(())
    }
}

impl std::error::Error for BackendError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_string_and_structured_json_both_deserialize() {
        let legacy: BackendError = serde_json::from_str(r#""HTTP 503""#).unwrap();
        assert_eq!(legacy.code, ErrorCode::OperationFailed);
        assert_eq!(legacy.detail.as_deref(), Some("HTTP 503"));

        let structured = BackendError::params_detail(
            ErrorCode::ControllerPortBusy,
            [("port", "19097")],
            "occupied",
        );
        let json = serde_json::to_string(&structured).unwrap();
        let back: BackendError = serde_json::from_str(&json).unwrap();
        assert_eq!(back, structured);
    }

    #[test]
    fn every_error_code_exists_in_zh_cn_frontend_catalog() {
        let raw = include_str!("../../src/i18n/locales/zh-CN/common.json");
        let parsed: serde_json::Value =
            serde_json::from_str(raw).expect("zh-CN/common.json must be valid JSON");
        let table = parsed
            .get("backendErrors")
            .and_then(serde_json::Value::as_object)
            .expect("zh-CN/common.json must contain backendErrors object");

        for &code in ErrorCode::ALL {
            let key = code.as_str();
            let val = table
                .get(key)
                .and_then(serde_json::Value::as_str)
                .unwrap_or_else(|| panic!("missing backendErrors.{key} in zh-CN/common.json"));
            assert!(
                !val.trim().is_empty(),
                "backendErrors.{key} in zh-CN/common.json must not be empty"
            );
        }

        for extra in table.keys() {
            assert!(
                ErrorCode::ALL.iter().any(|c| c.as_str() == extra),
                "stale backendErrors.{extra} in zh-CN/common.json has no matching ErrorCode variant"
            );
        }
    }
}
