-- Cloudflare D1 Migration: Add owner_user_id column and index for per-user HITL action isolation
ALTER TABLE actions ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'authorized-operator';

CREATE INDEX IF NOT EXISTS idx_actions_owner_user_id ON actions(owner_user_id);
