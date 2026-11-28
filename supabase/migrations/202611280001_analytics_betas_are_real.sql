-- A published prerelease is a real user's build (TOM-1145).
--
-- 202611110103 took any version with a prerelease tag as internal, which also
-- caught `0.28.0-beta.1`: the beta channel is a setting anyone can pick, and
-- one beta run hid every day of that install from the dashboard. Internal is
-- now what only the maintainer runs: build metadata (`+internal`), `0.1.0` and
-- any prerelease tag other than a published `-alpha.N`, `-beta.N` or `-rc.N`
-- (`-dev`, and checks' `0.0.0-check`).
--
-- An id marked only by such a prerelease leaves the list and its days are
-- rolled up again; one marked earlier by a beta keeps its mark from the first
-- event that is still internal.
begin;

create or replace function public.tomrade_analytics_internal_client(p_client text)
returns boolean
language sql
immutable
set search_path = ''
as $fn$
  select p_client ~ '\+'
      or p_client = '0.1.0'
      or (p_client ~ '-' and p_client !~ '^[0-9]+\.[0-9]+\.[0-9]+-(alpha|beta|rc)\.[0-9]+$');
$fn$;

do $do$
declare
  v_ids text[];
  v_day date;
begin
  update public.tomrade_analytics_internal i
     set since = f.since
    from (select e.anon_id, min(e.ts) as since
            from public.tomrade_analytics_event e
           where public.tomrade_analytics_internal_client(e.client)
           group by e.anon_id) f
   where f.anon_id = i.anon_id and f.since <> i.since;

  v_ids := array(
    select i.anon_id from public.tomrade_analytics_internal i
     where exists (select 1 from public.tomrade_analytics_event e where e.anon_id = i.anon_id)
       and not exists (select 1 from public.tomrade_analytics_event e
                        where e.anon_id = i.anon_id and public.tomrade_analytics_internal_client(e.client))
  );
  delete from public.tomrade_analytics_internal where anon_id = any (v_ids);
  for v_day in
    select distinct (e.ts at time zone 'utc')::date from public.tomrade_analytics_event e where e.anon_id = any (v_ids)
  loop
    perform public.tomrade_analytics_rollup(v_day, v_day);
  end loop;
end;
$do$;

commit;
