create table items (
  id uuid primary key,
  name text not null,
  note text,
  done boolean not null default false,
  created_at timestamptz not null default now()
);
