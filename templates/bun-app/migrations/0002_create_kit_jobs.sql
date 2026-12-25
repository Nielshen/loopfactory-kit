-- One row for each job of src/jobs.ts, written by src/kit/jobs.ts only.
create table kit_jobs (
  name text primary key,
  created_at timestamptz not null default now(),
  -- The run that has the job, or had it last.
  run uuid,
  -- While it runs, and after a process died in it: nobody else begins before this.
  lease_until timestamptz,
  -- The app was stopped in the middle: begin again without waiting for the next time.
  again boolean not null default false,
  started_at timestamptz,
  succeeded_at timestamptz,
  failed_at timestamptz,
  error text
);
