-- =====================================================================
-- GrowLand v6 — گفتگوی دوطرفه ادمین↔عضو، پیام گروهی، دسترسی‌های بیشتر مدیران،
--               پاک‌کردن تاریخچه XP و سوابق مدیریتی
-- روی دیتابیس زنده امن است و چندبار اجرا کردنش مشکلی ایجاد نمی‌کند.
-- =====================================================================

-- ۱) ستون‌های جدید گفتگو
-- admin_messages: user_id = عضوی که گفتگو مال اوست، from_id = فرستنده (ادمین یا خود عضو).
-- read_at = «طرف مقابل خوانده است».
alter table admin_messages add column if not exists reply_to bigint references admin_messages(id) on delete set null;
create index if not exists idx_admin_messages_reply_to on admin_messages (reply_to);
create index if not exists idx_admin_messages_unread_replies on admin_messages (user_id) where read_at is null and from_id = user_id;

-- ۲) سوابق مدیریتی (فقط از طریق توابع نوشته می‌شود؛ خواندن فقط برای سوپر ادمین)
create table if not exists admin_audit (
  id bigint generated always as identity primary key,
  admin_id uuid references profiles(id) on delete set null,
  admin_name text,
  target_id uuid references profiles(id) on delete set null,
  target_name text,
  action text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_admin_audit_created on admin_audit (created_at desc);
alter table admin_audit disable row level security;

create or replace function gl_audit(p_admin uuid, p_target uuid, p_action text, p_detail text default '') returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into admin_audit (admin_id, admin_name, target_id, target_name, action, detail)
  values (p_admin, (select name from profiles where id = p_admin),
          p_target, (select name from profiles where id = p_target),
          p_action, left(coalesce(p_detail, ''), 300));
end $$;

-- ۳) اعلان‌ها: فقط پیام‌هایی که «از طرف دیگران» آمده‌اند برای عضو نخوانده حساب می‌شوند
create or replace function my_unread(p_user uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'msgs', (select count(*) from admin_messages where user_id = p_user and from_id <> p_user and read_at is null),
    'threads', (select count(*) from report_messages m join reports r on r.id = m.report_id
                where r.user_id = p_user and m.sender_id <> p_user and m.read_at is null)
  )
$$;

create or replace function mark_msgs_read(p_user uuid) returns void
language sql security definer set search_path = public as $$
  update admin_messages set read_at = now() where user_id = p_user and from_id <> p_user and read_at is null
$$;

-- ۴) شمارنده‌های ادمین: + پاسخ‌های نخوانده‌ی اعضا
create or replace function admin_counts(p_admin uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_id uuid;
  v_role text;
  v_start timestamptz := gl_today()::timestamp at time zone 'Asia/Tehran';
begin
  select id, role into v_id, v_role from profiles where id = p_admin;
  if v_id is null or v_role = 'member' then raise exception 'GL_FORBIDDEN'; end if;
  return (
    with scope as (
      select p.id, p.xp from profiles p where v_role = 'super' or p.supervisor_id = v_id
    )
    select jsonb_build_object(
      'members', (select count(*) from scope),
      'xp', (select coalesce(sum(xp), 0) from scope),
      'pending', (select count(*) from reports r join scope s on s.id = r.user_id where r.status = 'pending'),
      'today', (select count(*) from reports r join scope s on s.id = r.user_id where r.created_at >= v_start),
      'replies', (select count(*) from admin_messages am join scope s on s.id = am.user_id
                  where am.from_id = am.user_id and am.read_at is null and am.user_id <> v_id)
    )
  );
end $$;

create or replace function app_badges(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_role text;
  v_c jsonb;
  v_u jsonb := my_unread(p_user);
begin
  select role into v_role from profiles where id = p_user;
  if v_role is not null and v_role <> 'member' then v_c := admin_counts(p_user); end if;
  return jsonb_build_object('msgs', coalesce((v_u->>'msgs')::int, 0),
                            'threads', coalesce((v_u->>'threads')::int, 0),
                            'pending', coalesce((v_c->>'pending')::int, 0),
                            'replies', coalesce((v_c->>'replies')::int, 0));
end $$;

-- ۵) ارسال پیام ادمین (تک‌نفره): حالا شناسه‌ی پیام را برمی‌گرداند و می‌تواند «پاسخ به» یک پیام باشد
drop function if exists send_admin_message(uuid, uuid, text);
create or replace function send_admin_message(p_from uuid, p_user uuid, p_content text, p_reply_to bigint default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
  v_text text := btrim(coalesce(p_content, ''));
  v_id bigint;
begin
  select * into a from profiles where id = p_from;
  select * into m from profiles where id = p_user;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if p_from = p_user then raise exception 'GL_FORBIDDEN'; end if;
  if not gl_can_manage(a, m) then raise exception 'GL_FORBIDDEN'; end if;
  if v_text = '' then raise exception 'GL_EMPTY'; end if;
  if char_length(v_text) > 2000 then raise exception 'GL_TOO_LONG'; end if;
  if p_reply_to is not null
     and not exists (select 1 from admin_messages where id = p_reply_to and user_id = p_user) then
    raise exception 'GL_BAD_VALUE';
  end if;
  insert into admin_messages (user_id, from_id, content, reply_to)
  values (p_user, p_from, v_text, p_reply_to) returning id into v_id;
  return v_id;
end $$;

-- ۶) پاسخ عضو به پیام ادمین
create or replace function reply_admin_message(p_user uuid, p_content text, p_reply_to bigint default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_text text := btrim(coalesce(p_content, ''));
  v_id bigint;
  v_streak int;
begin
  perform 1 from profiles where id = p_user and active for update;
  if not found then raise exception 'GL_NO_USER'; end if;
  if v_text = '' then raise exception 'GL_EMPTY'; end if;
  if char_length(v_text) > 2000 then raise exception 'GL_TOO_LONG'; end if;
  -- فقط وقتی ادمین گفتگو را شروع کرده باشد می‌توان پاسخ داد
  if not exists (select 1 from admin_messages where user_id = p_user and from_id <> p_user) then
    raise exception 'GL_NO_THREAD';
  end if;
  -- ضد اسپم: بعد از ۳ پیام پیاپی عضو، باید منتظر پاسخ ادمین ماند
  select count(*) into v_streak from (
    select from_id from admin_messages where user_id = p_user order by id desc limit 3
  ) t where t.from_id = p_user;
  if v_streak >= 3 then raise exception 'GL_REPLY_LIMIT'; end if;
  if p_reply_to is not null
     and not exists (select 1 from admin_messages where id = p_reply_to and user_id = p_user) then
    raise exception 'GL_BAD_VALUE';
  end if;
  insert into admin_messages (user_id, from_id, content, reply_to)
  values (p_user, p_user, v_text, p_reply_to) returning id into v_id;
  return v_id;
end $$;

-- ۷) ادمین: علامت «خوانده شد» برای پاسخ‌های یک عضو
create or replace function admin_mark_replies_read(p_admin uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a profiles; m profiles;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user;
  if a.id is null or m.id is null or p_admin = p_user or not gl_can_manage(a, m) then raise exception 'GL_FORBIDDEN'; end if;
  update admin_messages set read_at = now() where user_id = p_user and from_id = p_user and read_at is null;
end $$;

-- ۸) صندوق گفتگوهای ادمین (آخرین پیام هر عضو + تعداد پاسخ نخوانده)
create or replace function admin_inbox(p_admin uuid, p_q text default '', p_unread boolean default false,
                                       p_limit int default 20, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_id uuid;
  v_role text;
  v_nq text := gl_norm(p_q);
begin
  select id, role into v_id, v_role from profiles where id = p_admin;
  if v_id is null or v_role = 'member' then raise exception 'GL_FORBIDDEN'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.last_at desc, x.user_id)
    from (
      select * from (
        select p.id as user_id, p.name as user_name, l.content, l.created_at as last_at, l.from_id,
               (select count(*) from admin_messages u where u.user_id = p.id and u.from_id = p.id and u.read_at is null)::int as unread
        from profiles p
        join lateral (select m.content, m.created_at, m.from_id from admin_messages m
                      where m.user_id = p.id order by m.created_at desc, m.id desc limit 1) l on true
        where (v_role = 'super' or p.supervisor_id = v_id) and p.id <> v_id
          and (v_nq = '' or strpos(p.search_norm, v_nq) > 0)
      ) y
      where (not coalesce(p_unread, false) or y.unread > 0)
      order by y.last_at desc, y.user_id
      limit least(greatest(p_limit, 1), 50) offset greatest(p_offset, 0)
    ) x
  ), '[]'::jsonb);
end $$;

-- ۸.۱) حذف پیام: ادمین هر پیام گفتگوی اعضای تحت مدیریتش؛ عضو فقط پاسخ‌های خودش
create or replace function delete_admin_message(p_actor uuid, p_msg bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  o profiles;
  g admin_messages;
begin
  select * into g from admin_messages where id = p_msg;
  select * into a from profiles where id = p_actor;
  if g.id is null or a.id is null then raise exception 'GL_NO_USER'; end if;
  if g.user_id = p_actor then
    if g.from_id <> p_actor then raise exception 'GL_FORBIDDEN'; end if;
  else
    select * into o from profiles where id = g.user_id;
    if a.role = 'member' or not gl_can_manage(a, o) then raise exception 'GL_FORBIDDEN'; end if;
    if g.from_id <> p_actor then perform gl_audit(p_actor, g.user_id, 'msg_delete', left(g.content, 80)); end if;
  end if;
  delete from admin_messages where id = p_msg;
end $$;

-- ۹) پیام گروهی: all = همه‌ی اعضای تحت مدیریت (سوپر: همه)، field = یک حوزه، role = یک نقش
create or replace function admin_broadcast(p_admin uuid, p_scope text, p_value text, p_content text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  v_text text := btrim(coalesce(p_content, ''));
  v_n int;
begin
  select * into a from profiles where id = p_admin;
  if a.id is null or a.role = 'member' then raise exception 'GL_FORBIDDEN'; end if;
  if v_text = '' then raise exception 'GL_EMPTY'; end if;
  if char_length(v_text) > 2000 then raise exception 'GL_TOO_LONG'; end if;
  if p_scope not in ('all', 'field', 'role') then raise exception 'GL_BAD_VALUE'; end if;
  if p_scope = 'role' and coalesce(p_value, '') not in ('member', 'admin') then raise exception 'GL_BAD_VALUE'; end if;
  if p_scope = 'field' and coalesce(btrim(p_value), '') = '' then raise exception 'GL_BAD_VALUE'; end if;

  insert into admin_messages (user_id, from_id, content)
  select p.id, p_admin, v_text
  from profiles p
  where p.id <> p_admin and p.active
    and (a.role = 'super' or p.supervisor_id = a.id)
    and (p_scope = 'all'
         or (p_scope = 'field' and p.field = btrim(p_value))
         or (p_scope = 'role' and p.role = p_value));
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'GL_NO_TARGET'; end if;
  perform gl_audit(p_admin, null, 'broadcast', format('%s نفر · %s', v_n, left(v_text, 80)));
  return jsonb_build_object('sent', v_n);
end $$;

-- ۱۰) ویرایش مشخصات عضو توسط مدیر (ادمین فقط «عضو»های تحت سرپرستی خودش)
create or replace function admin_update_profile(p_admin uuid, p_user uuid, p_name text, p_age int,
                                                p_city text, p_field text, p_phone text) returns void
language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
  v_field text := nullif(btrim(coalesce(p_field, '')), '');
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user for update;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if not gl_can_manage(a, m) or (a.role = 'admin' and m.role <> 'member') then raise exception 'GL_FORBIDDEN'; end if;
  if char_length(gl_fa(p_name)) not between 1 and 80 then raise exception 'GL_BAD_VALUE'; end if;
  if p_age is null or p_age not between 5 and 120 then raise exception 'GL_BAD_VALUE'; end if;
  if coalesce(p_phone, '') !~ '^09[0-9]{9}$' then raise exception 'GL_BAD_VALUE'; end if;
  if v_field is not null and not exists (select 1 from fields where name = v_field) then raise exception 'GL_BAD_VALUE'; end if;
  update profiles set name = p_name, age = p_age, city = p_city, field = v_field, phone = p_phone where id = p_user;
  perform gl_audit(p_admin, p_user, 'profile_edit', 'ویرایش مشخصات');
end $$;

-- ۱۱) بازنشانی رمز عبور (سوپر ادمین: همه جز سوپر ادمین‌های دیگر؛ ادمین: اعضای تحت سرپرستی)
create or replace function admin_reset_password(p_admin uuid, p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if p_admin = p_user or not gl_can_manage(a, m) or m.role = 'super' or (a.role = 'admin' and m.role <> 'member') then
    raise exception 'GL_FORBIDDEN';
  end if;
  if coalesce(p_password, '') = '' or char_length(p_password) < 4 or char_length(p_password) > 100 then
    raise exception 'GL_BAD_VALUE';
  end if;
  update profiles set password = p_password where id = p_user;
  perform gl_audit(p_admin, p_user, 'password_reset', 'بازنشانی رمز عبور');
end $$;

-- ۱۲) پاک‌کردن تاریخچه‌ی XP (همه یا چند رویداد). XP کل تغییر نمی‌کند.
-- توجه: رتبه‌بندی هفتگی/ماهانه از همین تاریخچه حساب می‌شود و با پاک‌کردن اثر آن حذف می‌شود.
create or replace function admin_clear_xp_history(p_admin uuid, p_user uuid, p_ids bigint[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
  v_n int;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if not gl_can_manage(a, m) then raise exception 'GL_FORBIDDEN'; end if;
  delete from xp_events where user_id = p_user and (p_ids is null or id = any(p_ids));
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform gl_audit(p_admin, p_user, 'xp_clear', case when p_ids is null then format('کل تاریخچه (%s مورد)', v_n) else format('%s مورد', v_n) end);
  end if;
  return jsonb_build_object('deleted', v_n);
end $$;

-- ۱۳) پذیرش عضو بدون سرپرست
create or replace function admin_claim_member(p_admin uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare a profiles; m profiles;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user for update;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if a.role = 'member' or m.role <> 'member' or m.supervisor_id is not null or not m.active then raise exception 'GL_FORBIDDEN'; end if;
  update profiles set supervisor_id = p_admin where id = p_user;
  perform gl_audit(p_admin, p_user, 'claim', 'پذیرش به‌عنوان سرپرست');
end $$;

-- ۱۴) فهرست سوابق (فقط سوپر ادمین)
create or replace function admin_audit_list(p_admin uuid, p_limit int default 30, p_offset int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where id = p_admin and role = 'super') then raise exception 'GL_FORBIDDEN'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc) from (
      select id, admin_name, target_name, action, detail, created_at from admin_audit
      order by created_at desc, id desc
      limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)
    ) x), '[]'::jsonb);
end $$;

-- ۱۵) اقدامات حساس قبلی هم در سوابق ثبت می‌شوند (منطق قبلی بدون تغییر + یک خط ثبت)
create or replace function admin_set_xp(p_admin uuid, p_user uuid, p_new int, p_expected int, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
  v_delta int;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user for update;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if not gl_can_manage(a, m) then raise exception 'GL_FORBIDDEN'; end if;
  if p_new is null or p_new < 0 or p_new > 10000000 then raise exception 'GL_BAD_VALUE'; end if;
  if p_expected is not null and m.xp <> p_expected then raise exception 'GL_CONFLICT'; end if;
  v_delta := p_new - m.xp;
  if v_delta = 0 then
    return jsonb_build_object('xp', m.xp, 'delta', 0);
  end if;
  update profiles set xp = p_new where id = p_user;
  insert into xp_events (user_id, delta, reason, kind, by_id)
  values (p_user, v_delta, coalesce(nullif(btrim(p_reason), ''), 'تنظیم توسط ادمین'), 'admin', p_admin);
  perform gl_audit(p_admin, p_user, 'xp_set', format('%s → %s', m.xp, p_new));
  return jsonb_build_object('xp', p_new, 'delta', v_delta);
end $$;

create or replace function admin_set_active(p_admin uuid, p_user uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if p_admin = p_user or m.role = 'super' or not gl_can_manage(a, m) then raise exception 'GL_FORBIDDEN'; end if;
  update profiles set active = coalesce(p_active, true) where id = p_user;
  perform gl_audit(p_admin, p_user, case when coalesce(p_active, true) then 'activate' else 'deactivate' end, '');
end $$;

create or replace function admin_delete_reports(p_admin uuid, p_ids bigint[], p_revoke boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  o profiles;
  r reports;
  v_del int := 0;
  v_xp int := 0;
  v_cur int;
  v_d int;
begin
  select * into a from profiles where id = p_admin;
  if a.id is null or a.role = 'member' then raise exception 'GL_FORBIDDEN'; end if;
  for r in select * from reports where id = any(coalesce(p_ids, '{}'::bigint[])) order by id for update loop
    select * into o from profiles where id = r.user_id;
    if not gl_can_manage(a, o) then raise exception 'GL_FORBIDDEN'; end if;
    if coalesce(p_revoke, false) and r.xp_awarded > 0 then
      select xp into v_cur from profiles where id = r.user_id for update;
      v_d := least(r.xp_awarded, coalesce(v_cur, 0));
      if v_d > 0 then
        update profiles set xp = xp - v_d where id = r.user_id;
        insert into xp_events (user_id, delta, reason, kind, by_id)
        values (r.user_id, -v_d, 'حذف گزارش توسط ادمین', 'admin', p_admin);
        v_xp := v_xp + v_d;
      end if;
      update activity set count = greatest(0, count - 1)
      where user_id = r.user_id and day = (r.created_at at time zone 'Asia/Tehran')::date;
    end if;
    delete from reports where id = r.id;
    v_del := v_del + 1;
  end loop;
  if v_del > 0 then perform gl_audit(p_admin, null, 'reports_delete', format('%s گزارش، %s XP برگردانده شد', v_del, v_xp)); end if;
  return jsonb_build_object('deleted', v_del, 'xp_revoked', v_xp);
end $$;

create or replace function super_delete_user(p_admin uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  m profiles;
begin
  select * into a from profiles where id = p_admin;
  select * into m from profiles where id = p_user;
  if a.id is null or m.id is null then raise exception 'GL_NO_USER'; end if;
  if p_admin = p_user then raise exception 'GL_FORBIDDEN'; end if;
  if not (a.role = 'super' or (a.role = 'admin' and m.role = 'member' and m.supervisor_id = a.id)) then
    raise exception 'GL_FORBIDDEN';
  end if;
  perform gl_audit(p_admin, p_user, 'user_delete', 'حذف عضو');
  delete from profiles where id = p_user;
end $$;

-- ۱۶) دسترسی‌ها (جدول سوابق و تابع ثبت مستقیم در دسترس کلید عمومی نیستند)
grant execute on all functions in schema public to anon, authenticated;
revoke all on admin_audit from anon, authenticated;
revoke execute on function gl_audit(uuid, uuid, text, text) from public, anon, authenticated;
notify pgrst, 'reload schema';
