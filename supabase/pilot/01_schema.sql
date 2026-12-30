-- Connect LA — directory database for the live single-page app (docs/index.html)
--
-- Run this once, in a NEW Supabase project (SQL Editor -> paste -> Run), then
-- run 02_seed.sql and 03_feedback.sql. Everything is inside one transaction: if any part fails,
-- nothing is changed. It will stop with "already exists" if a `resources`
-- table is already there, on purpose.
--
-- This is separate from ../schema.sql and ../migrations, which belong to the
-- React version that is archived after the pilot. Do not run both.
--
-- What the public can do: read published listings, and nothing else.
-- What the public can never read: contact people, emails, internal notes, who
-- added a row, unpublished rows, and the team views at the bottom.
-- There are no user accounts and no table that holds anything about a visitor.

begin;

-- ---------------------------------------------------------------------------
-- categories: every label the app files listings under, in one place.
-- `kind` says which part of the app uses it (listing type, home tile, topic).
--
-- To add a section to the app, add a row with kind = 'section' and put its id
-- in the `sections` list of the listings that belong there. Nothing else is
-- needed: the tile and page appear once a published listing is in it.
-- ---------------------------------------------------------------------------
create table public.categories (
  kind        text not null check (kind in ('type','home','reentry','youth','life','senior','lgbtq','library','transport','job','section')),
  id          text not null check (id ~ '^[a-z][a-z0-9_]*$'),
  label_en    text not null,
  label_es    text not null,
  -- Order for verification calls: 1 is first. Null means "after the rest".
  call_order  smallint,
  -- Sections only: a line under the page title, and where the tile sorts.
  intro_en    text not null default '',
  intro_es    text not null default '',
  sort_order  smallint not null default 100,
  show_in_app boolean not null default true,
  primary key (kind, id)
);

-- ---------------------------------------------------------------------------
-- areas and zip_codes: which part of Southern California a ZIP belongs to.
-- The app downloads this whole list and does the lookup on the phone. A
-- visitor's ZIP code is never sent to the database.
-- A row covers one ZIP (zip_from = zip_to) or a range. The narrowest row wins,
-- so to correct one ZIP, add a row for just that ZIP.
-- area_id null means "we do not cover this ZIP".
-- ---------------------------------------------------------------------------
create table public.areas (
  id        text primary key check (id ~ '^[a-z][a-z0-9_]*$'),
  label_en  text not null,
  label_es  text not null,
  -- Rough center, only used to sort by distance.
  lat       double precision not null,
  lng       double precision not null
);

create table public.zip_codes (
  zip_from  text not null check (zip_from ~ '^\d{5}$'),
  zip_to    text not null check (zip_to ~ '^\d{5}$'),
  area_id   text references public.areas (id),
  primary key (zip_from, zip_to),
  check (zip_from <= zip_to)
);

-- ---------------------------------------------------------------------------
-- resources: the directory.
-- ---------------------------------------------------------------------------
create table public.resources (
  -- Short permanent id. Saved listings on people's phones and the anonymous
  -- counts both use it, so never change or reuse one.
  id                 text primary key check (id ~ '^[a-z0-9][a-z0-9_-]{1,59}$'),
  name               text not null check (btrim(name) <> ''),
  -- New rows stay hidden until someone switches this on.
  published          boolean not null default false,

  type               text not null,
  type_kind          text not null default 'type' check (type_kind = 'type'),
  -- Every list below can hold several values, so one listing can sit in as
  -- many categories and sections as it needs.
  home_categories    text[] not null default '{}',
  sections           text[] not null default '{}',
  is_reentry         boolean not null default false,
  is_lgbtq           boolean not null default false,
  reentry_topics     text[] not null default '{}',
  youth_topics       text[] not null default '{}',
  life_topics        text[] not null default '{}',
  senior_topics      text[] not null default '{}',
  lgbtq_topics       text[] not null default '{}',
  library_topics     text[] not null default '{}',
  transport_topics   text[] not null default '{}',
  transport_areas    text[] not null default '{}',
  job_topics         text[] not null default '{}',
  -- Pages where this listing is the "start here" card.
  start_here_on      text[] not null default '{}'
                     check (start_here_on <@ array['seniors','youth','lgbtq','transport','library']),

  phone              text not null default '',
  phone_note_en      text not null default '',
  phone_note_es      text not null default '',
  website            text not null default '' check (website = '' or website ~* '^https?://[^\s"<>]+$'),
  social             jsonb not null default '[]' check (jsonb_typeof(social) = 'array'),
  signup_url         text not null default '' check (signup_url = '' or signup_url ~* '^https://[^\s"<>]+$'),

  -- shown        address confirmed
  -- unconfirmed  shown with "Address not yet confirmed"
  -- private      never shown: shelters, residences, safety programs
  -- none         phone or online service with no walk-in location
  address_mode       text not null default 'unconfirmed' check (address_mode in ('shown','unconfirmed','private','none')),
  address            text not null default '',
  zip                text not null default '' check (zip = '' or zip ~ '^\d{5}$'),
  lat                double precision,
  lng                double precision,

  hours_en           text not null default '',
  hours_es           text not null default '',
  description_en     text not null default '',
  description_es     text not null default '',
  eligibility        text not null default '',
  cost               text not null default '',
  languages          text[] not null default '{}',

  -- being_verified  shows "Being verified · Call to confirm hours"
  -- verified        a person called and confirmed every field
  -- official        a government agency's own listing: shows the source and
  --                 "Call ahead to confirm hours", never "Human verified"
  verification_status text not null default 'being_verified'
                     check (verification_status in ('being_verified','verified','official')),
  -- The day a person last confirmed the listing by phone or in person.
  last_verified_on   date check (last_verified_on is null or last_verified_on >= date '2026-01-01'),
  -- The day the details were last looked up online. Not a verification.
  details_checked_on date,
  -- Where the listing came from, as the reader sees it, and a link to it.
  source_label       text not null default '',
  source_url         text not null default '' check (source_url = '' or source_url ~* '^https://[^\s"<>]+$'),

  -- Job fairs and other dated items. The database stops showing them the
  -- moment they end. Leave both empty for ordinary listings.
  event_starts_at    timestamptz,
  event_ends_at      timestamptz,

  -- Internal. The public role has no permission to read any of these.
  contact_person     text not null default '',
  email              text not null default '',
  internal_notes     text not null default '',
  added_by           text not null default '',
  airtable_id        text unique,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  foreign key (type_kind, type) references public.categories (kind, id),

  -- A private location cannot be stored at all, so no mistake in the app can
  -- show it. Publishing a shelter's address can get someone killed.
  constraint private_has_no_location check (
    address_mode not in ('private','none') or (address = '' and lat is null and lng is null)
  ),
  constraint private_has_no_zip check (address_mode <> 'private' or zip = ''),
  constraint published_is_reachable check (not published or phone <> '' or website <> ''),
  constraint published_has_description check (not published or description_en <> ''),
  -- "Human verified" always comes with the date somebody called.
  constraint verified_has_date check (verification_status <> 'verified' or last_verified_on is not null),
  constraint official_has_source check (verification_status <> 'official' or source_label <> ''),
  constraint event_has_both_times check ((event_starts_at is null) = (event_ends_at is null)),
  constraint event_ends_after_start check (event_ends_at > event_starts_at and event_ends_at < event_starts_at + interval '60 days'),
  constraint point_is_complete check ((lat is null) = (lng is null))
);

create index resources_published_idx on public.resources (name) where published;

-- Reject a misspelled topic instead of quietly losing the listing, and keep
-- updated_at honest.
create function public.resources_before_write() returns trigger
language plpgsql set search_path = '' as $$
declare
  bad text;
begin
  select string_agg(x.kind || ':' || x.id, ', ') into bad
  from (
    select 'home' as kind, unnest(new.home_categories) as id
    union all select 'section',   unnest(new.sections)
    union all select 'reentry',   unnest(new.reentry_topics)
    union all select 'youth',     unnest(new.youth_topics)
    union all select 'life',      unnest(new.life_topics)
    union all select 'senior',    unnest(new.senior_topics)
    union all select 'lgbtq',     unnest(new.lgbtq_topics)
    union all select 'library',   unnest(new.library_topics)
    union all select 'transport', unnest(new.transport_topics)
    union all select 'job',       unnest(new.job_topics)
  ) x
  where not exists (select 1 from public.categories c where c.kind = x.kind and c.id = x.id);
  if bad is not null then
    raise exception 'Unknown category or topic: %. Add it to the categories table first, or fix the spelling.', bad;
  end if;
  if tg_op = 'UPDATE' then new.updated_at := now(); end if;
  return new;
end $$;

create trigger resources_before_write before insert or update on public.resources
  for each row execute function public.resources_before_write();

-- ---------------------------------------------------------------------------
-- Security. Two locks, both needed:
--   1. Permissions: the public role is given SELECT on named columns only. A
--      column added later is private until someone grants it here.
--   2. Row-level security: even those columns only for published rows.
-- No insert, update or delete is granted, so the public key cannot edit.
-- ---------------------------------------------------------------------------
alter table public.categories enable row level security;
alter table public.areas      enable row level security;
alter table public.zip_codes  enable row level security;
alter table public.resources  enable row level security;

revoke all on public.categories, public.areas, public.zip_codes, public.resources from public, anon, authenticated;
revoke all on function public.resources_before_write() from public, anon, authenticated;

create policy categories_read on public.categories for select to anon, authenticated using (show_in_app);
create policy areas_read      on public.areas      for select to anon, authenticated using (true);
create policy zip_codes_read  on public.zip_codes  for select to anon, authenticated using (true);
create policy resources_read_published on public.resources for select to anon, authenticated
  using (published and (event_ends_at is null or event_ends_at > now()));

grant usage on schema public to anon, authenticated;
grant select on public.categories, public.areas, public.zip_codes to anon, authenticated;
grant select (
  id, name, published, type, home_categories, is_reentry, is_lgbtq, reentry_topics, youth_topics,
  life_topics, senior_topics, lgbtq_topics, library_topics, transport_topics, transport_areas,
  job_topics, start_here_on, phone, phone_note_en, phone_note_es, website, social, signup_url,
  address_mode, address, zip, lat, lng, hours_en, hours_es, description_en, description_es,
  eligibility, cost, languages, verification_status, last_verified_on, details_checked_on,
  source_label, source_url, sections, event_starts_at, event_ends_at, updated_at
) on public.resources to anon, authenticated;

-- The secret key is used by one thing only, the weekly backup, which reads.
grant usage on schema public to service_role;
revoke all on public.categories, public.areas, public.zip_codes, public.resources from service_role;
grant select on public.categories, public.areas, public.zip_codes, public.resources to service_role;

-- ---------------------------------------------------------------------------
-- Team views (dashboard only; the public role cannot open them).
-- ---------------------------------------------------------------------------

-- Who to call next. Housing, food, health, documents and reentry come first,
-- never-called before overdue. "Overdue" is 30 days.
create view public.verification_queue with (security_invoker = true) as
select
  r.id, r.name, r.phone,
  coalesce(o.call_order, case when r.is_reentry then 5 else 9 end) as call_order,
  case
    when r.event_ends_at is not null then 'event on ' || to_char(r.event_starts_at at time zone 'America/Los_Angeles', 'Mon DD') || ', confirm it is still on'
    when r.last_verified_on is null then 'never called'
    else 'last confirmed ' || (current_date - r.last_verified_on) || ' days ago'
  end as reason,
  r.last_verified_on, r.hours_en, r.address, r.internal_notes
from public.resources r
left join lateral (
  select min(c.call_order) as call_order from public.categories c
  where c.kind = 'home' and c.id = any (r.home_categories)
) o on true
where r.published
  and (r.event_ends_at is null or r.event_ends_at > now())
  and (r.last_verified_on is null or r.last_verified_on < current_date - 30)
order by r.event_starts_at nulls last, call_order, (r.last_verified_on is not null), r.last_verified_on, r.name;

-- "Fresh listings": the share a person confirmed in the last 30 days.
create view public.listing_freshness with (security_invoker = true) as
select
  coalesce(c.label_en, 'All listings') as category,
  count(distinct r.id) as published,
  count(distinct r.id) filter (where r.last_verified_on >= current_date - 30) as confirmed_last_30_days,
  round(100.0 * count(distinct r.id) filter (where r.last_verified_on >= current_date - 30) / nullif(count(distinct r.id), 0), 1) as percent_fresh
from public.resources r
left join public.categories c on c.kind = 'home' and c.id = any (r.home_categories)
where r.published and r.event_ends_at is null
group by grouping sets ((), (c.label_en))
having grouping(c.label_en) = 1 or c.label_en is not null
order by grouping(c.label_en) desc, 1;

revoke all on public.verification_queue, public.listing_freshness from public, anon, authenticated;

comment on table  public.resources is 'Connect LA directory. The public can read published rows only.';
comment on column public.resources.internal_notes is 'Team only. Never shown in the app.';
comment on column public.resources.published is 'Off hides the listing from everyone.';
comment on column public.resources.last_verified_on is 'Fill this in only after a person called and confirmed every field.';

commit;
