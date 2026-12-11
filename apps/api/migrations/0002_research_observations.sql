CREATE TABLE IF NOT EXISTS research_observations (
  ticker text NOT NULL,
  bucket bigint NOT NULL,
  observed_at text NOT NULL,
  data text NOT NULL,
  PRIMARY KEY (ticker, bucket)
);
CREATE INDEX IF NOT EXISTS research_observations_time ON research_observations (observed_at);
CREATE TABLE IF NOT EXISTS research_summaries (
  ticker text PRIMARY KEY,
  bucket bigint NOT NULL,
  data text NOT NULL
);
