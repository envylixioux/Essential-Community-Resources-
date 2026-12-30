-- Connect LA — app ratings and problem reports. Run after 02_seed.sql.
--
-- Visitors can send. They can never read, change or delete anything here, not
-- even what they sent themselves.
-- Nothing about the sender is kept: no name, contact, internet address,
-- device, location or ZIP. The time is rounded down to the hour.
--
-- To read what people sent, open these in the Table Editor:
--   review_list      open problem reports, most urgent first
--   app_ratings      every app rating and comment
--   rating_summary   ratings by week
-- To close a report, open listing_reports and change `status`.

begin;

create table public.app_ratings (
  id       bigint generated always as identity primary key,
  -- A random code from the phone, so a resend is not counted twice.
  ref      text not null unique check (ref ~ '^[a-z0-9]{8,40}$'),
  sent_at  timestamptz not null default date_trunc('hour', now()),
  stars    smallint not null check (stars between 1 and 5),
  found    text check (found in ('yes','some','no')),
  comment  text not null default '' check (length(comment) <= 500),
  lang     text not null default 'en' check (lang ~ '^[a-z]{2,3}(-[A-Za-z]{2,4})?$')
);

-- "Was this helpful?" on one listing.
create table public.listing_ratings (
  id          bigint generated always as identity primary key,
  ref         text not null unique check (ref ~ '^[a-z0-9]{8,40}$'),
  sent_at     timestamptz not null default date_trunc('hour', now()),
  resource_id text not null check (resource_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'),
  helpful     boolean not null,
  comment     text not null default '' check (length(comment) <= 300),
  lang        text not null default 'en' check (lang ~ '^[a-z]{2,3}(-[A-Za-z]{2,4})?$')
);

create table public.listing_reports (
  id            bigint generated always as identity primary key,
  ref           text not null unique check (ref ~ '^[a-z0-9]{8,40}$'),
  sent_at       timestamptz not null default date_trunc('hour', now()),
  about         text not null default 'resource' check (about in ('resource','employer','right','missing')),
  resource_id   text not null default '' check (resource_id = '' or resource_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'),
  -- Filled in by the database from the directory, not by the sender.
  resource_name text not null default '',
  issue         text not null check (issue in ('phone','address','closed','full','unsafe','employment','eligibility','website','missing','other')),
  details       text not null default '' check (length(details) <= 500),
  lang          text not null default 'en' check (lang ~ '^[a-z]{2,3}(-[A-Za-z]{2,4})?$'),
  -- For the team. new -> checking -> fixed or no_problem.
  status        text not null default 'new' check (status in ('new','checking','fixed','no_problem','spam')),
  team_notes    text not null default '',
  closed_on     date,
  constraint missing_says_what check (about <> 'missing' or btrim(details) <> '')
);
create index listing_reports_open_idx on public.listing_reports (resource_id, issue) where status in ('new','checking');

-- Set by the rule below, never by hand. While it is set the app shows "Being
-- verified" and asks people to call first. The listing itself is not touched
-- and is never hidden by a report.
alter table public.resources add column recheck_since date;
comment on column public.resources.recheck_since is 'Set when two separate reports say closed or unsafe. Clears when those reports are closed.';
grant select (recheck_since) on public.resources to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Before a row is saved: ignore anything the sender may not set, remove
-- contact details from ratings, and stop floods. The limits count everybody
-- together, because counting per person would mean tracking people. When a
-- limit is reached the phone keeps the message and tries again another day.
-- ---------------------------------------------------------------------------
create function public.feedback_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  hour_now timestamptz := date_trunc('hour', now());
  in_hour int; in_day int; name_found text;
begin
  new.sent_at := hour_now;
  execute format('select count(*) filter (where sent_at = $1), count(*) from public.%I where sent_at > $1 - interval ''24 hours''', tg_table_name)
    into in_hour, in_day using hour_now;
  if in_hour >= 60 or in_day >= 400 then
    raise exception 'Too many messages right now' using errcode = 'P0001', hint = 'try_later';
  end if;

  if tg_table_name = 'listing_reports' then
    new.status := 'new'; new.team_notes := ''; new.closed_on := null; new.resource_name := '';
    if new.about = 'missing' then
      new.resource_id := ''; new.issue := 'missing';
    elsif new.about = 'resource' then
      select r.name into name_found from public.resources r where r.id = new.resource_id and r.published;
      new.resource_name := coalesce(name_found, 'Not in the database: ' || new.resource_id);
      if (select count(*) from public.listing_reports p where p.resource_id = new.resource_id and p.sent_at > hour_now - interval '24 hours') >= 10 then
        raise exception 'Too many messages about this listing' using errcode = 'P0001', hint = 'try_later';
      end if;
    else
      new.resource_name := new.resource_id;
    end if;
  else
    new.comment := regexp_replace(new.comment, '[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}', '[removed]', 'gi');
    new.comment := regexp_replace(new.comment, '(\+?1[\s.-]*)?\(?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}', '[removed]', 'g');
  end if;
  return new;
end $$;

create trigger app_ratings_before     before insert on public.app_ratings     for each row execute function public.feedback_before_insert();
create trigger listing_ratings_before before insert on public.listing_ratings for each row execute function public.feedback_before_insert();
create trigger listing_reports_before before insert on public.listing_reports for each row execute function public.feedback_before_insert();

-- ---------------------------------------------------------------------------
-- Two open reports that a listing is closed or unsafe, sent in different
-- hours within 30 days, put it back to "Being verified". One report never
-- does, so one person tapping twice cannot change what others see. When the
-- team closes the reports the label comes back by itself.
-- ---------------------------------------------------------------------------
create function public.reports_after_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  serious int;
begin
  if new.about <> 'resource' then return null; end if;
  select count(distinct p.sent_at) into serious from public.listing_reports p
    where p.resource_id = new.resource_id and p.issue in ('closed','unsafe') and p.status in ('new','checking')
      and p.sent_at > now() - interval '30 days';
  if serious >= 2 then
    update public.resources set recheck_since = current_date where id = new.resource_id and recheck_since is null;
  elsif not exists (select 1 from public.listing_reports p where p.resource_id = new.resource_id
                    and p.issue in ('closed','unsafe') and p.status in ('new','checking')) then
    update public.resources set recheck_since = null where id = new.resource_id and recheck_since is not null;
  end if;
  return null;
end $$;
create trigger listing_reports_after after insert or update of status on public.listing_reports
  for each row execute function public.reports_after_change();

create function public.reports_closed_on() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.closed_on := case when new.status in ('new','checking') then null else coalesce(new.closed_on, current_date) end;
  return new;
end $$;
create trigger listing_reports_closed before update of status on public.listing_reports
  for each row execute function public.reports_closed_on();

-- ---------------------------------------------------------------------------
-- Permissions: send only, and only the columns named here.
-- ---------------------------------------------------------------------------
alter table public.app_ratings     enable row level security;
alter table public.listing_ratings enable row level security;
alter table public.listing_reports enable row level security;
revoke all on public.app_ratings, public.listing_ratings, public.listing_reports from public, anon, authenticated, service_role;
revoke all on function public.feedback_before_insert(), public.reports_after_change(), public.reports_closed_on() from public, anon, authenticated;

create policy app_ratings_send     on public.app_ratings     for insert to anon with check (stars between 1 and 5);
create policy listing_ratings_send on public.listing_ratings for insert to anon with check (resource_id <> '');
create policy listing_reports_send on public.listing_reports for insert to anon with check (status = 'new' and team_notes = '');
grant insert (ref, stars, found, comment, lang)                      on public.app_ratings     to anon;
grant insert (ref, resource_id, helpful, comment, lang)              on public.listing_ratings to anon;
grant insert (ref, about, resource_id, issue, details, lang)         on public.listing_reports to anon;

-- ---------------------------------------------------------------------------
-- Team views (dashboard only).
-- ---------------------------------------------------------------------------
create view public.review_list with (security_invoker = true) as
select
  case when p.issue = 'unsafe' then '1 Unsafe' when p.issue = 'closed' then '2 Closed' when p.issue in ('phone','address') then '3 Wrong contact' else '4 Other' end as priority,
  coalesce(nullif(p.resource_name, ''), 'Missing from the app') as listing,
  p.issue, p.details,
  to_char(p.sent_at at time zone 'America/Los_Angeles', 'Mon DD, YYYY') as sent,
  (select count(*) from public.listing_reports o where p.resource_id <> '' and o.resource_id = p.resource_id and o.status in ('new','checking')) as open_reports_here,
  r.recheck_since is not null as shows_being_verified,
  r.phone as phone_in_app, r.address as address_in_app, r.website as website_in_app,
  p.status, p.lang, p.id as report_id, p.resource_id as listing_id
from public.listing_reports p
left join public.resources r on r.id = p.resource_id
where p.status in ('new','checking')
order by 1, p.sent_at, p.id;

create view public.rating_summary with (security_invoker = true) as
select
  to_char(date_trunc('week', sent_at at time zone 'America/Los_Angeles'), 'Mon DD, YYYY') as week_of,
  count(*) as ratings,
  round(avg(stars), 1) as average_stars,
  count(*) filter (where found = 'yes') as found_it,
  count(*) filter (where found = 'some') as found_some,
  count(*) filter (where found = 'no') as did_not_find_it,
  count(*) filter (where comment <> '') as comments
from public.app_ratings
group by date_trunc('week', sent_at at time zone 'America/Los_Angeles')
order by date_trunc('week', sent_at at time zone 'America/Los_Angeles') desc;

revoke all on public.review_list, public.rating_summary from public, anon, authenticated, service_role;

comment on table public.app_ratings     is 'App ratings from visitors. Anonymous. Visitors can send, never read.';
comment on table public.listing_ratings is 'Was this listing helpful? Anonymous.';
comment on table public.listing_reports is 'Problem reports. Read them in review_list; change status here to close one.';

commit;
