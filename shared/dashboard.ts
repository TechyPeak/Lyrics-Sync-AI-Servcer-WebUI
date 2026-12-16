export type ReviewState = "review" | "approved" | "rejected" | "published";

export type Track = {
  id: string;
  title: string;
  artist: string;
  state: string;
  review_state?: ReviewState | null;
  review_updated_utc?: string | null;
  review_note?: string | null;
  updated_utc?: string;
  language?: string;
  method?: string;
  line_count?: number;
  duration_seconds?: number;
  signals?: string[];
  phrase_hits?: string[];
  manual_checks?: string[];
  artifact_id?: string;
  artifact_available?: boolean;
  audio_available?: boolean;
  staging_sha256?: string | null;
  version_count?: number;
  existing_lrc_kind?: "missing" | "plain" | "synchronized" | null;
  source: string;
  attempts?: number;
  detail?: string;
  album?: string | null;
  artwork_url?: string | null;
  reviewer?: string | null;
  candidate_version?: string | null;
};

export type Health = { name: string; state: string; detail: string };

export type ServiceInfo = {
  active: string;
  sub: string;
  result: string;
  enabled?: string;
  next_run_utc?: string;
  last_run_utc?: string;
  started_utc?: string;
};

export type DiskUsage = {
  mount: string;
  used_gib: number;
  total_gib: number;
  available_gib: number;
  used_percent: number;
  nvme_temp_c?: number | null;
};

export type SystemResources = {
  cpu_percent: number | null;
  cpu_cores?: number | null;
  cpu_temp_c?: number | null;
  load_avg?: [number, number, number] | null;
  ram_used_mib: number | null;
  ram_total_mib: number | null;
  ram_available_mib?: number | null;
  ram_used_percent: number | null;
  disk?: DiskUsage | null;
};

export type GpuTelemetry = {
  name: string;
  utilization_percent: number;
  used_mib: number;
  total_mib: number;
  free_mib?: number | null;
  temp_c?: number | null;
  power_draw_w?: number | null;
  power_limit_w?: number | null;
};

export type PublicationRecord = {
  id: string;
  track_id: string;
  title?: string | null;
  artist?: string | null;
  status: string;
  timestamp_utc: string;
  candidate_sha256?: string | null;
  target_sha256?: string | null;
  target_filename?: string | null;
  backup_available?: boolean;
  had_previous?: boolean | null;
  existing_synchronized_protected?: boolean;
  rolled_back?: boolean;
  rolled_back_utc?: string | null;
  operator?: string | null;
  reason?: string | null;
};

export type ActivityLogSeverity = "INFO" | "WARN" | "ERROR" | "GPU" | "DONE";

export type ActivityLogEntry = {
  id: string;
  timestamp_utc: string;
  severity: ActivityLogSeverity;
  service: string;
  event: string;
  track?: string | null;
  detail?: string | null;
};

export type LrcVersionMeta = {
  version_id: string;
  created_utc: string;
  sha256: string;
  line_count: number;
  size_bytes: number;
  operator?: string | null;
  note?: string | null;
};

export type LrcDetailResponse = {
  track_id: string;
  title: string;
  artist: string;
  content: string;
  sha256: string;
  line_count: number;
  review_state: ReviewState;
  existing_lrc_kind: "missing" | "plain" | "synchronized";
  existing_synchronized_protected: boolean;
  target_filename: string;
  versions: LrcVersionMeta[];
};

export type AuthSession = {
  authenticated: boolean;
  username: string | null;
  csrf_token: string | null;
  expires_utc?: string | null;
};

export type DashboardData = {
  schema_version: number;
  transport: "live" | "snapshot";
  collected_utc: string;
  host: string;
  server_local: string;
  timezone: string;
  kernel?: string | null;
  system_resources: SystemResources | null;
  schedule: {
    start: string;
    end: string;
    in_window: boolean;
    next_run_utc: string | null;
    timer_enabled: boolean;
    timer_active: boolean;
    max_heavy_jobs: number;
    sequential: boolean;
  };
  publication_enabled: boolean | null;
  service: ServiceInfo & {
    state: "running" | "idle" | "failed" | "deferred" | "unknown";
    worker_count: number | null;
    current_track: Track | null;
    heartbeat_stage: string | null;
    heartbeat_utc: string | null;
  };
  counts: {
    library_total: number | null;
    existing_synchronized: number | null;
    existing_plain: number | null;
    missing_lyrics: number | null;
    ai_pending: number | null;
    ledger_total: number | null;
    completed: number | null;
    staged_review: number | null;
    approved?: number | null;
    rejected_review?: number | null;
    published?: number | null;
    rejected: number | null;
    failed: number | null;
    deferred: number | null;
    historical_results: number;
    flagged_results: number;
  };
  pending: Track[];
  ledger: Track[];
  history: Track[];
  publications?: PublicationRecord[];
  activity_log?: ActivityLogEntry[];
  last_run: {
    status: string;
    finished_utc: string | null;
    started_utc: string | null;
    processed: number | null;
    failed: number | null;
    deferred: number | null;
    stopped_reason: string | null;
  };
  lrclib: {
    service: ServiceInfo;
    timer: ServiceInfo;
    last_run_utc: string | null;
    current_tracks: number | null;
    skipped_existing: number | null;
    queried: number | null;
    writes: number | null;
    no_match: number | null;
    uncertain: number | null;
    errors: number | null;
  };
  health: Health[];
  gpu: GpuTelemetry | null;
  policy: {
    default_model: string;
    escalation: string[];
    demucs: string;
    manual_checks: string[];
    flag_only: boolean;
  };
  warnings: string[];
};
