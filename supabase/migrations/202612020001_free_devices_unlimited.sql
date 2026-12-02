-- A free account may register any number of machines (TOM-1159). A subscription never allows fewer than
-- the free plan: with no free limit, no plan has one.
begin;

create or replace function public.tomrade_free_device_limit() returns integer
language sql immutable set search_path = '' as $$ select null::integer $$;

create or replace function public.tomrade_device_allowance(p_user uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('plan', e.plan, 'limit',
        case when e.device_limit is null or public.tomrade_free_device_limit() is null then null
          else greatest(e.device_limit, public.tomrade_free_device_limit()) end)
      from public.tomrade_entitlements e
      where e.user_id = p_user and (e.expires_at is null or e.expires_at > now())),
    jsonb_build_object('plan', 'free', 'limit', public.tomrade_free_device_limit()))
$$;

revoke all on function public.tomrade_free_device_limit(), public.tomrade_device_allowance(uuid) from public, anon, authenticated;

commit;
