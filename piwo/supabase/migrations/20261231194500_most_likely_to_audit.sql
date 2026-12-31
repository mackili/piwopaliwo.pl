-- The audit trigger that every new public table gets (db_set_audit_fields)
-- needs created_at, which it doesn't add by itself.
alter table public.wml_player
    add column if not exists created_at timestamptz not null default now();
alter table public.wml_vote
    add column if not exists created_at timestamptz not null default now();
