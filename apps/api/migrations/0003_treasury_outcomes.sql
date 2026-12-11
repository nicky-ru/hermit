CREATE TABLE IF NOT EXISTS treasury_valuations (
  treasury text NOT NULL,
  bucket bigint NOT NULL,
  observed_at text NOT NULL,
  data text NOT NULL,
  PRIMARY KEY (treasury, bucket)
);
CREATE INDEX IF NOT EXISTS treasury_valuations_time ON treasury_valuations (treasury, observed_at);
CREATE INDEX IF NOT EXISTS paid_thesis_hash ON payments (lower(data::jsonb #>> '{call,thesisHash}'));
CREATE INDEX IF NOT EXISTS treasury_rebalance_epoch ON tx_history ((data::jsonb ->> 'epoch')) WHERE kind = 'rebalance';
