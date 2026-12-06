export type CaptureMode = 'System' | 'Apps' | 'Tun';
export type ProxyMode = 'Rule' | 'Global' | 'Direct';
export type ListenerType = 'Mixed' | 'Http' | 'Socks';
export type GroupStrategy = 'UrlTest' | 'Fallback' | 'LoadBalance' | 'Select';
export type RuleMatch = 'Domain' | 'DomainSuffix' | 'Ipv4Cidr';
export type RuleAction = 'Proxy' | 'Direct' | 'Reject';
export type FaultPolicy = 'Direct' | 'Block';
export type ProcessKind = 'Name' | 'Path';
export type CoreState = 'Stopped' | 'Starting' | 'Running' | { Crashed: { exit_code: number | null } };
export type ComponentState =
  | 'NotInstalled'
  | 'Stopped'
  | 'Running'
  | 'NeedsUpdate'
  | 'OwnedByOtherUser'
  | { Error: { message: string } };

export type NodeRef =
  | { subscription_id: string; name: string }
  | { manual_id: string };

export type GroupRef =
  | { Subscription: string }
  | { Custom: string };

export type ExitMember = NodeRef | { group: GroupRef };

export interface SubscriptionNode {
  name: string;
  proxy_type: string;
  server: string;
  port?: number;
}

export interface SubscriptionUsage {
  upload: number | null;
  download: number | null;
  total: number | null;
  expire: number | null;
}

export type FetchResult =
  | { Ok: { node_count: number; skipped_tailscale?: number } }
  | { Failed: { reason: string } };

export interface Subscription {
  id: string;
  name: string;
  url: string;
  update_interval_mins: number | null;
  fallback_exit: string | null;
  fallback_listener?: string | null;
  last_updated: number | null;
  last_result: FetchResult | null;
  nodes: SubscriptionNode[];
  usage?: SubscriptionUsage | null;
}

export interface TailscaleOpts {
  hostname: string;
  exit_node: string;
  ephemeral: boolean;
  udp: boolean;
  auth_key: string | null;
  interface: string | null;
  login_state: 'LoggedIn' | 'NeedsLogin' | 'Failed';
  ip?: string | null;
}

export interface ManualNode {
  id: string;
  name: string;
  groups: string[];
  kind:
    | { Proxy: { protocol: string; server: string; port: number; uuid?: string; sni?: string; pbk?: string; sid?: string; fp?: string; vision?: boolean; udp?: boolean; mlkem?: boolean; tls?: boolean; username?: string; password?: string; yamlText?: string } }
    | { Tailscale: TailscaleOpts };
}

export interface NodeGroup {
  id: string;
  name: string;
  members: NodeRef[];
}

export type ExitKind =
  | { Node: { node: NodeRef } }
  | { Group: { strategy: GroupStrategy; members: ExitMember[]; selected: NodeRef | null } }
  | 'Direct';

export interface Exit {
  id: string;
  name: string;
  kind: ExitKind;
  interface: string | null;
  hidden?: boolean;
}

export interface PortRule {
  matcher: RuleMatch;
  value: string;
  action: RuleAction;
}

export interface Listener {
  id: string;
  name: string;
  listener_type: ListenerType;
  listen: string;
  port: number;
  auth: { username: string; password: string } | null;
  exit: string | null;
  user_enabled: boolean;
  routing?: { rules: PortRule[]; unmatched: RuleAction } | null;
  failed_port?: boolean;
  /** 系统托管入口：不在「代理」页展示，端口在设置中修改 */
  managed?: 'system';
}

export interface DelayResult {
  ms: number | null;
  tested_at: number;
  error?: 'Timeout' | 'Failed' | 'NotFound' | 'NoCore' | null;
  stale?: boolean;
}

export interface ConnectionItem {
  id: string;
  listener: string;
  process: string;
  target: string;
  node: string;
  protocol: 'TCP' | 'UDP';
  uploadRate: number;
  downloadRate: number;
  uploaded: number;
  downloaded: number;
}

export interface CoreLogItem {
  id: string;
  timestamp: string;
  level: 'error' | 'warning' | 'info' | 'debug';
  message: string;
  raw: string;
}

export interface ProcessEntry {
  kind: ProcessKind;
  value: string;
}

export interface ProcessRule {
  id: string;
  name: string;
  processes: ProcessEntry[];
  learned: string[];
  node: NodeRef | null;
  interface: string | null;
  on_fault: FaultPolicy;
  reset_on_change: boolean;
  user_enabled: boolean;
  ai_app?: string | null;
}

export interface RuleStatusView {
  action: 'Proxy' | 'Direct' | 'Block' | 'Pending' | 'Failed' | 'Unknown';
  reason: string | null;
  up_bps: number;
  down_bps: number;
}

export interface FlowItem {
  pid: number;
  rule_id: string;
  exe_path: string;
  host: string;
  port: number;
  udp: boolean;
  age_ms: number;
  sent: number;
  received: number;
}

export interface AiAppConflict {
  rule_id: string;
  rule_name: string;
  process: string;
  removes_rule: boolean;
}

export interface AiAppItem {
  id: string;
  name: string;
  source?: 'builtin' | 'custom';
  hidden?: boolean;
  customized?: boolean;
  launch_path?: string | null;
  download_url: string;
  test_url: string;
  processes: string[];
  on_fault?: FaultPolicy;
  reset_on_change?: boolean;
  interface?: string | null;
  installed: boolean;
  running: boolean;
  rule_id: string | null;
  enabled: boolean;
  node: NodeRef | null;
  held: AiAppConflict[];
  delay?: DelayResult;
}

export interface AppConfigDraft {
  name: string;
  launch_path: string;
  processes: string[];
  test_url: string;
  on_fault: FaultPolicy;
  reset_on_change: boolean;
  interface: string | null;
  node?: NodeRef | null;
  enabled?: boolean;
}

export interface NetInterface {
  guid: string;
  friendly_name: string;
  description: string;
  is_up: boolean;
}

export interface RunningProcess {
  pid: number;
  name: string;
  exe_path: string;
}

export interface MonitorTarget {
  proxy: string;
  node: NodeRef;
  label: string;
  used_by: string[];
  fails: number;
  down: boolean;
  last_ms: number | null;
  last_failure: 'Timeout' | 'Failed' | { OverLimit: number } | null;
  probed: boolean;
}

export interface NodeMonitorSettings {
  enabled: boolean;
  members: ExitMember[];
  interval_secs: number;
  fail_threshold: number;
  latency_limit_ms: number | null;
  notify_recovery: boolean;
}

export interface SettingsModel {
  autostart: boolean;
  controller_port: number;
  delay_test_interval_mins: number | null;
  delay_test_url: string;
  node_monitor: NodeMonitorSettings;
  exit_prompt: boolean;
}

export interface UiPreferences {
  listener_id: string | null;
  system_listener_id: string | null;
  capture_mode: CaptureMode;
  /** 分流模式，仅作用于系统代理与 TUN，不影响「代理」页中的 listener */
  proxy_mode: ProxyMode;
  auto_connect: boolean;
  close_to_tray: boolean;
  selected_apps: string[];
  taskbar_status: {
    enabled: boolean;
    mode: 'Rotate' | { Fixed: string };
    traffic: 'Values' | 'Chart';
  };
  skip_ai_reset_prompt: boolean;
}

export type UpdateState =
  | { kind: 'Idle' }
  | { kind: 'Checking' }
  | { kind: 'Downloading'; version: string; progress: number }
  | { kind: 'Ready'; version: string; notes: string }
  | { kind: 'Installing'; version: string };

export interface TailnetPeer {
  host_name: string;
  dns_name: string;
  ips: string[];
  online: boolean;
  exit_node_option: boolean;
}

export interface RateSample {
  ts: number;
  up: number;
  down: number;
}

export type NavRoute =
  | 'overview'
  | 'listeners'
  | 'ai-apps'
  | 'process-routing'
  | 'subscriptions'
  | 'nodes'
  | 'connections'
  | 'logs'
  | 'settings'
  | 'diagnostics';
