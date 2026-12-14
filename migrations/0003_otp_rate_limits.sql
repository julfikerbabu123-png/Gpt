CREATE TABLE IF NOT EXISTS otp_rate_limits (
  scope_key TEXT PRIMARY KEY,
  window_started_at TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0)
);

CREATE INDEX IF NOT EXISTS idx_otp_rate_limits_window
  ON otp_rate_limits(window_started_at);
