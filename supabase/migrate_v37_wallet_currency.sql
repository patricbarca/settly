-- Apple Pay: guardar la moneda del pago (antes todo quedaba en la moneda del Personal).
create or replace function public.wallet_capture(p_token text, p_id text, p_merchant text, p_amount numeric, p_date text, p_currency text)
 returns text language plpgsql security definer set search_path to 'public', 'extensions'
as $function$
declare
  d wallet_devices; gid text; me text; v_data jsonb; eid text; label text; dt date; cur text; exp jsonb;
begin
  if p_token is null or length(p_token) < 20 then return 'bad_token'; end if;
  select * into d from wallet_devices where token_hash = encode(digest(p_token, 'sha256'), 'hex');
  if d.user_id is null then return 'bad_token'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000000 then return 'bad_input'; end if;
  if p_id is null or p_id !~ '^[A-Za-z0-9-]{8,64}$' then return 'bad_input'; end if;
  if d.uses_day = current_date and d.uses >= 200 then return 'limit'; end if;
  update wallet_devices
     set last_used = now(),
         uses = case when uses_day = current_date then uses + 1 else 1 end,
         uses_day = current_date
   where token_hash = d.token_hash;
  select g.id, gm.member_id, g.data into gid, me, v_data
    from groups g join group_members gm on gm.group_id = g.id and gm.user_id = d.user_id
   where coalesce(g.data->>'personal', 'false') = 'true'
   order by g.created_at limit 1;
  if gid is null then return 'no_personal'; end if;
  eid := 'wal_' || p_id;
  if exists (select 1 from jsonb_array_elements(coalesce(v_data->'expenses', '[]'::jsonb)) e where e->>'id' = eid) then
    return 'dup';
  end if;
  -- Quita números sueltos y restos de moneda ("$ .") del nombre del comercio.
  label := regexp_replace(coalesce(p_merchant, ''), '[$€£¥₫]+[\s.,]*', ' ', 'g');
  label := initcap(trim(regexp_replace(regexp_replace(label, '\m\d+\M', ' ', 'g'), '\s+', ' ', 'g')));
  label := trim(both ' .,-' from label);
  if label = '' then label := 'Apple Pay'; end if;
  label := left(label, 80);
  begin dt := p_date::date; exception when others then dt := current_date; end;
  cur := upper(trim(coalesce(p_currency, '')));
  if cur !~ '^[A-Z]{3}$' or cur = upper(coalesce(v_data->>'currency', '')) then cur := null; end if;
  exp := jsonb_build_object(
    'id', eid, 'label', label, 'amount', round(p_amount, 2),
    'payerId', me, 'participantIds', jsonb_build_array(me), 'splits', null,
    'category', 'otros', 'date', to_char(dt, 'YYYY-MM-DD'), 'createdBy', me,
    'source', 'wallet', 'importedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  if cur is not null then exp := exp || jsonb_build_object('currency', cur); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', d.user_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', d.user_id::text, true);
  perform public.add_expense(gid, exp, null, null);
  return 'ok';
end $function$;

-- La firma vieja (builds ≤1.8.4) sigue funcionando, sin moneda.
create or replace function public.wallet_capture(p_token text, p_id text, p_merchant text, p_amount numeric, p_date text)
 returns text language sql security definer set search_path to 'public', 'extensions'
as $$ select public.wallet_capture(p_token, p_id, p_merchant, p_amount, p_date, null) $$;

grant execute on function public.wallet_capture(text, text, text, numeric, text, text) to anon, authenticated;
