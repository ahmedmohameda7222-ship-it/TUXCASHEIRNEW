-- Draft autosave writes actual_count_micros before a count has been posted.
-- The original ledger check predates draft persistence and rejects every
-- counted draft line. Keep the existing nonnegative-count check and require
-- exact complete variance arithmetic for a posted line. No row rewrites.
alter table public.stocktake_lines
  drop constraint stocktake_lines_check,
  add constraint stocktake_lines_draft_or_posted_ck check (
    (posting_expected_on_hand_micros is null and variance_micros is null)
    or (
      actual_count_micros is not null
      and posting_expected_on_hand_micros is not null
      and variance_micros is not null
      and variance_micros = actual_count_micros - posting_expected_on_hand_micros
    )
  );
