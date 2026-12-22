-- Source colors for the reporting views (ADR 0009). Optional: without one a source takes the next
-- color from the FLO.OS palette. Staff set it in Reporting setup, like the other source settings.
alter table public.lead_sources add column color text
  check (color is null or color ~ '^#[0-9a-fA-F]{6}$');
