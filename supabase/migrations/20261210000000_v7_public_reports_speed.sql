-- =====================================================================
-- GrowLand v7 — گزارش‌های عمومی + پاسخ خصوصی فقط برای ادمین‌ها + سرعت
-- روی دیتابیس زنده امن است و چندبار اجرا کردنش مشکلی ایجاد نمی‌کند.
-- باید «بعد از» همه‌ی مهاجرت‌های قبلی اجرا شود (در supabase.sql همین‌طور است).
-- =====================================================================

-- ۱) ایندکس فید گزارش‌ها (مرتب‌سازی بدون sort)
create index if not exists idx_reports_feed on reports (created_at desc, id desc);

-- ۲.۰) اصلاح باگ: برای عضوِ «بدون سرپرست» (supervisor_id = NULL) نتیجه NULL می‌شد و شرط
--      `if not gl_can_manage(...)` در توابع دیگر خطا نمی‌داد؛ یعنی هر ادمینی می‌توانست روی اعضای بدون سرپرست
--      هم عمل کند. حالا همیشه true/false برمی‌گرداند (اعضای بدون سرپرست فقط دست سوپر ادمین‌اند تا «پذیرش» شوند).
create or replace function gl_can_manage(a profiles, m profiles) returns boolean
language sql immutable as $$
  select coalesce(
    a.id is not null and m.id is not null
    and (a.role = 'super' or (a.role = 'admin' and m.supervisor_id = a.id)),
    false)
$$;

-- ۲) چه کسی می‌تواند به یک گزارش پاسخ بدهد؟
--    سوپر ادمین: گزارش همه — ادمین: فقط گزارش اعضایی که سرپرستشان است — عضو عادی: هیچ‌کس، حتی صاحب گزارش.
--    (برای باز کردن پاسخ به «هر ادمین روی هر گزارش» فقط شرط همین تابع را عوض کنید.)
create or replace function gl_can_reply(a profiles, o profiles) returns boolean
language sql immutable as $$
  select coalesce(
    a.id is not null and o.id is not null and a.id <> o.id
    and a.active and a.role in ('admin', 'super') and gl_can_manage(a, o),
    false)
$$;

-- ۳) فید عمومی گزارش‌ها (صفحه‌بندی‌شده). متن گزارش برای همه‌ی اعضای واردشده دیده می‌شود؛
--    وضعیت، تعداد پاسخ و پاسخ‌ها فقط برای صاحب گزارش و ادمینِ مجاز برمی‌گردد.
create or replace function report_feed(
  p_viewer uuid, p_q text default '', p_mine boolean default false,
  p_limit int default 15, p_offset int default 0
) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v profiles;
  v_q text := lower(btrim(coalesce(p_q, '')));
  v_nq text := gl_norm(p_q);
begin
  select * into v from profiles where id = p_viewer and active;
  if v.id is null then raise exception 'GL_NO_USER'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id desc)
    from (
      select r.id, r.user_id, p.name as user_name, p.field as user_field, p.role as user_role,
             r.content, r.xp_awarded, r.created_at,
             (r.user_id = v.id) as mine,
             c.can_reply,
             case when r.user_id = v.id or c.can_reply then r.status end as status,
             case when r.user_id = v.id or c.can_reply
                  then (select count(*) from report_messages m where m.report_id = r.id)::int end as replies,
             case when r.user_id = v.id
                  then (select count(*) from report_messages m
                        where m.report_id = r.id and m.sender_id <> r.user_id and m.read_at is null)::int end as unread
      from reports r
      join profiles p on p.id = r.user_id
      cross join lateral (select gl_can_reply(v, p) as can_reply) c
      where p.active
        and (not coalesce(p_mine, false) or r.user_id = v.id)
        and (v_q = '' or strpos(p.search_norm, v_nq) > 0 or strpos(lower(r.content), v_q) > 0)
      order by r.created_at desc, r.id desc
      limit least(greatest(p_limit, 1), 50) offset greatest(p_offset, 0)
    ) x
  ), '[]'::jsonb);
end $$;

-- ۴) پاسخ‌های یک گزارش: فقط صاحب گزارش یا ادمینِ مجاز (بقیه خطای GL_FORBIDDEN می‌گیرند)
create or replace function report_thread(p_viewer uuid, p_report bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v profiles;
  r reports;
  o profiles;
  v_can boolean;
begin
  select * into v from profiles where id = p_viewer and active;
  if v.id is null then raise exception 'GL_NO_USER'; end if;
  select * into r from reports where id = p_report;
  if r.id is null then raise exception 'GL_NO_REPORT'; end if;
  select * into o from profiles where id = r.user_id;
  v_can := gl_can_reply(v, o);
  if r.user_id <> v.id and not v_can then raise exception 'GL_FORBIDDEN'; end if;
  return jsonb_build_object(
    'can_reply', v_can,
    'status', r.status,
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'sender_id', m.sender_id, 'sender_name', s.name, 'sender_role', s.role,
               'content', m.content, 'created_at', m.created_at) order by m.created_at, m.id)
      from (select * from report_messages where report_id = p_report order by created_at, id limit 300) m
      left join profiles s on s.id = m.sender_id
    ), '[]'::jsonb));
end $$;

-- ۵) ارسال پاسخ: فقط ادمین/سوپر ادمینِ مجاز؛ پاسخ، گزارش را «بررسی‌شده» می‌کند
create or replace function send_report_message(p_sender uuid, p_report bigint, p_content text) returns void
language plpgsql security definer set search_path = public as $$
declare
  s profiles;
  r reports;
  o profiles;
  v_text text := btrim(coalesce(p_content, ''));
begin
  select * into s from profiles where id = p_sender and active;
  select * into r from reports where id = p_report for update;
  if s.id is null then raise exception 'GL_NO_USER'; end if;
  if r.id is null then raise exception 'GL_NO_REPORT'; end if;
  select * into o from profiles where id = r.user_id;
  if not gl_can_reply(s, o) then raise exception 'GL_ONLY_ADMIN'; end if;
  if v_text = '' then raise exception 'GL_EMPTY'; end if;
  if char_length(v_text) > 2000 then raise exception 'GL_TOO_LONG'; end if;
  insert into report_messages (report_id, sender_id, content) values (p_report, p_sender, v_text);
  update reports set status = 'reviewed' where id = p_report and status <> 'reviewed';
end $$;

-- ۶) بسته‌شدن مسیر مستقیم به پاسخ‌ها: از این پس فقط از طریق توابع بالا خوانده/نوشته می‌شوند
alter table report_messages enable row level security;
revoke all on report_messages from anon, authenticated;
do $$
begin
  begin
    alter publication supabase_realtime drop table report_messages;
  exception when others then null;
  end;
end $$;

-- ۷) رمز عبور دیگر از طریق API مستقیم قابل خواندن نیست (هیچ بخشی از اپ آن را نمی‌خواند)
do $$
begin
  revoke select on profiles from anon, authenticated;
  grant select (id, name, age, city, phone, field, role, supervisor_id, xp, created_at, search_norm, active)
    on profiles to anon, authenticated;
exception when others then
  raise notice 'profiles column hardening skipped: %', sqlerrm;
end $$;

-- ۸) بوت اپ در یک درخواست: پروفایل + رتبه + نشانگرها + خلاصه‌ی رشد + آخرین پیام ادمین + ساعت سرور
create or replace function app_boot(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p profiles;
  v_last jsonb;
begin
  select * into p from profiles where id = p_user;
  if p.id is null then return null; end if;
  select jsonb_build_object('id', m.id, 'content', m.content, 'created_at', m.created_at,
                            'read_at', m.read_at, 'sender', jsonb_build_object('name', s.name))
    into v_last
  from admin_messages m
  left join profiles s on s.id = m.from_id
  where m.user_id = p_user and m.from_id <> p_user
  order by m.created_at desc, m.id desc limit 1;
  return jsonb_build_object(
    'self', jsonb_build_object('id', p.id, 'name', p.name, 'age', p.age, 'city', p.city, 'phone', p.phone,
              'field', p.field, 'role', p.role, 'xp', p.xp, 'supervisor_id', p.supervisor_id,
              'created_at', p.created_at, 'active', p.active),
    'rank', case when p.active then gl_rank_of(p.id) end,
    'badges', app_badges(p_user),
    'growth', case when p.active then growth_summary(p_user) end,
    'last_msg', case when v_last is null then '[]'::jsonb else jsonb_build_array(v_last) end,
    'now', now());
end $$;

-- ۹) لیست اعضا: رتبه با یک پنجره‌ی واحد (به‌جای یک اسکن کامل جدول برای هر ردیف)
create or replace function members_page(
  p_q text default '', p_field text default '', p_lo int default null, p_hi int default null,
  p_sort text default 'xp', p_limit int default 24, p_offset int default 0
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := gl_norm(p_q);
  v_total int;
  v_rows jsonb;
begin
  select count(*) into v_total from profiles p
  where p.active
    and (v_q = '' or strpos(p.search_norm, v_q) > 0)
    and (coalesce(p_field, '') = '' or p.field = p_field)
    and (p_lo is null or p.xp >= p_lo)
    and (p_hi is null or p.xp < p_hi);

  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into v_rows from (
    select p.id, p.name, p.age, p.city, p.field, p.role, p.xp, p.supervisor_id, p.created_at,
           rk.rank,
           coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'xp', s.xp) order by s.xp desc, s.id)
                     from (select s2.id, s2.name, s2.xp from skills s2 where s2.user_id = p.id
                           order by s2.xp desc, s2.id limit 3) s), '[]'::jsonb) as skills
    from profiles p
    join (select a.id, (row_number() over (order by a.xp desc, coalesce(a.created_at, 'infinity') asc, a.id asc))::int as rank
          from profiles a where a.active) rk on rk.id = p.id
    where p.active
      and (v_q = '' or strpos(p.search_norm, v_q) > 0)
      and (coalesce(p_field, '') = '' or p.field = p_field)
      and (p_lo is null or p.xp >= p_lo)
      and (p_hi is null or p.xp < p_hi)
    order by (case when p_sort = 'name' then p.name end) asc nulls last,
             (case when p_sort = 'new' then p.created_at end) desc nulls last,
             p.xp desc, p.created_at asc, p.id asc
    limit least(greatest(p_limit, 1), 60) offset greatest(p_offset, 0)
  ) t;

  return jsonb_build_object('rows', v_rows, 'total', v_total);
end $$;

-- ۱۰) آمار جامعه: «برترین عضو» بدون محاسبه‌ی پنجره روی کل جدول
create or replace function community_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'members', count(*),
    'total_xp', coalesce(sum(p.xp), 0),
    'avg_level', coalesce(round(avg(p.xp / gl_cfg('level_xp') + 1)), 0),
    'reports', (select count(*) from reports),
    'top_name', (select t.name from profiles t where t.active
                 order by t.xp desc, t.created_at asc nulls last, t.id asc limit 1)
  )
  from profiles p where p.active
$$;

-- ۱۱) دسترسی‌ها
grant execute on function report_feed(uuid, text, boolean, int, int) to anon, authenticated;
grant execute on function report_thread(uuid, bigint) to anon, authenticated;
grant execute on function send_report_message(uuid, bigint, text) to anon, authenticated;
grant execute on function app_boot(uuid) to anon, authenticated;
grant execute on function members_page(text, text, int, int, text, int, int) to anon, authenticated;
grant execute on function community_stats() to anon, authenticated;

-- ۱۲) نام قابل‌مشاهده: حساب پیش‌فرض با نام «سوپر ادمین» ساخته شده بود؛ نام نقش نباید در اپ دیده شود
update profiles set name = 'مدیریت گرولند' where name = 'سوپر ادمین';

notify pgrst, 'reload schema';
