/**
 * لایه داده: همه‌ی فراخوانی‌های Supabase فقط از اینجا انجام می‌شوند.
 * هر تابع یا داده برمی‌گرداند یا ApiError (با پیام فارسی) پرتاب می‌کند؛
 * پس هیچ خطایی بی‌صدا نادیده گرفته نمی‌شود.
 */
import { sb, SELF_COLS, syncClockFrom } from './db.js';
import { normFa, fixFa, fa2en, tierXpRange, escLike } from './rules.js';

/* ---------- خطا ---------- */
const MESSAGES = {
  GL_NO_USER: 'کاربر پیدا نشد',
  GL_FORBIDDEN: 'شما اجازه انجام این کار را ندارید',
  GL_EMPTY: 'متن نمی‌تواند خالی باشد',
  GL_TOO_LONG: 'متن بیش از حد طولانی است',
  GL_BAD_VALUE: 'مقدار واردشده مجاز نیست',
  GL_LOCKED: 'این گزارش دیگر قابل تغییر نیست',
  GL_CONFLICT: 'این مقدار هم‌زمان توسط شخص دیگری تغییر کرد؛ اطلاعات به‌روز شد، دوباره تلاش کنید',
  GL_SUP_SELF: 'یک نفر نمی‌تواند سرپرست خودش باشد',
  GL_SUP_NOT_ADMIN: 'سرپرست باید ادمین باشد',
  GL_SUP_CYCLE: 'این انتخاب باعث ایجاد حلقه در سرپرستی می‌شود',
  '23505': 'این مورد قبلاً ثبت شده است',
  '23503': 'این مورد به اطلاعات دیگری وابسته است',
  '23514': 'مقدار واردشده مجاز نیست',
  '22P02': 'مقدار واردشده معتبر نیست',
  GL_NO_THREAD: 'پاسخ فقط پس از ارسال پیام توسط ادمین ممکن است',
  GL_REPLY_LIMIT: 'پیام‌های پیاپی شما ارسال شد؛ لطفاً منتظر پاسخ ادمین بمانید',
  GL_NO_TARGET: 'گیرنده‌ای برای این پیام پیدا نشد',
  GL_NO_REPORT: 'این گزارش پیدا نشد (ممکن است حذف شده باشد)',
  GL_ONLY_ADMIN: 'فقط ادمین‌ها (سرپرست همین عضو یا سوپر ادمین) می‌توانند به گزارش‌ها پاسخ بدهند',
  PGRST202: 'دیتابیس به‌روز نیست؛ فایل supabase.sql را در Supabase اجرا کنید',
};
const NETWORK_RE = /failed to fetch|networkerror|network request|load failed|fetch|timeout|abort|offline/i;

export class ApiError extends Error {
  constructor(message, { code = '', network = false, cause } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.network = network;
    this.cause = cause;
  }
}

export function toApiError(err) {
  if (err instanceof ApiError) return err;
  const msg = String(err?.message || '');
  const code = String(err?.code || '');
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  // پیام‌هایی که خودمان با raise exception 'GL_...' ساخته‌ایم
  const gl = Object.keys(MESSAGES).find((k) => k.startsWith('GL_') && msg.includes(k));
  if (gl) return new ApiError(MESSAGES[gl], { code: gl, cause: err });
  if (offline || (!code && NETWORK_RE.test(msg)) || err?.name === 'AbortError') {
    return new ApiError('ارتباط با سرور برقرار نشد. اینترنت خود را بررسی کنید و دوباره تلاش کنید.', { network: true, code: 'network', cause: err });
  }
  if (MESSAGES[code]) return new ApiError(MESSAGES[code], { code, cause: err });
  // کد/متن خطا هم نشان داده می‌شود تا ریشه‌یابی ساده باشد
  const detail = [code, msg].filter(Boolean).join(': ').slice(0, 140);
  return new ApiError(`خطای غیرمنتظره‌ای رخ داد${detail ? ` (${detail})` : ''}`, { code: code || 'unknown', cause: err });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * اجرای یک query/rpc: خطا را به ApiError تبدیل می‌کند و {data,count} برمی‌گرداند.
 * retry فقط برای «خواندن»‌ها: روی شبکه‌ی ناپایدار یک بار دیگر (بعد از مکث کوتاه) امتحان می‌شود.
 * نوشتن‌ها هرگز خودکار تکرار نمی‌شوند (جلوگیری از ثبت دوباره).
 */
async function run(builder, { retry = 0 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    let err = null;
    try {
      res = await builder;
      if (res.error) err = toApiError(res.error);
    } catch (e) {
      err = toApiError(e);
    }
    if (!err) return { data: res.data, count: res.count ?? null };
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!(err.network && attempt < retry && !offline)) throw err;
    await wait(500 * (attempt + 1));
  }
}
const read = (builder) => run(builder, { retry: 1 });
const rpc = (name, args) => run(sb.rpc(name, args)).then((r) => r.data);
const rpcRead = (name, args) => read(sb.rpc(name, args)).then((r) => r.data);

/* ---------- نشست و پروفایل ---------- */
export async function login(phone, password) {
  const data = await rpc('gl_login', { p_phone: fa2en(phone), p_password: password });
  if (!data) throw new ApiError('شماره یا رمز عبور اشتباه است', { code: 'bad_credentials' });
  if (data.active === false) throw new ApiError('حساب شما غیرفعال شده است. با ادمین تماس بگیرید.', { code: 'inactive' });
  return data.id;
}

/** null فقط وقتی برمی‌گردد که کاربر واقعاً وجود ندارد؛ خطای شبکه همیشه throw می‌شود */
export async function fetchSelf(id) {
  const { data } = await read(sb.from('profiles').select(SELF_COLS).eq('id', id).maybeSingle());
  return data;
}

/**
 * بوت اپ در یک درخواست: پروفایل + رتبه + نشانگرها + خلاصه‌ی رشد + آخرین پیام ادمین (+ ساعت سرور).
 * اگر index.html همان لحظه‌ی بازشدن درخواست را شروع کرده باشد (window.__glBoot) نتیجه‌ی همان مصرف می‌شود.
 * اگر دیتابیس هنوز به‌روز نشده باشد به روش قدیمی برمی‌گردد.
 */
async function takeEarlyBoot(id) {
  const p = typeof window !== 'undefined' ? window.__glBoot : null;
  if (!p || window.__glBootUid !== id) return undefined;
  window.__glBoot = null; // یک‌بار مصرف
  window.__glBootUid = null;
  const r = await p;
  if (!r) return undefined; // درخواست اولیه شکست خورده → درخواست عادی
  if (r.d?.now) syncClockFrom(r.d.now, r.t0, r.t1);
  return r.d;
}

export async function boot(id) {
  try {
    let d = await takeEarlyBoot(id);
    if (d === undefined) {
      const t0 = Date.now();
      d = await rpcRead('app_boot', { p_user: id });
      if (d?.now) syncClockFrom(d.now, t0, Date.now());
    }
    return d
      ? { user: d.self, rank: d.rank ?? null, badges: d.badges || null, growth: d.growth || null, lastMsg: d.last_msg || null }
      : { user: null, rank: null, badges: null, growth: null, lastMsg: null };
  } catch (e) {
    if (e?.code !== 'PGRST202') throw e;
    return { user: await fetchSelf(id), rank: null, badges: null, growth: null, lastMsg: null };
  }
}
export const badges = (id) => rpcRead('app_badges', { p_user: id });

export async function register(f) {
  const { data } = await run(
    sb.from('profiles')
      .insert({
        name: fixFa(f.name), age: parseInt(fa2en(f.age), 10), city: fixFa(f.city),
        phone: fa2en(f.phone), password: f.password, field: f.field || null,
      })
      .select('id').single(),
  );
  return data.id;
}

export async function updateProfile(id, f) {
  const patch = {
    name: fixFa(f.name), age: parseInt(fa2en(f.age), 10), city: fixFa(f.city),
    phone: fa2en(f.phone), field: f.field || null,
  };
  if (f.password) patch.password = f.password;
  await run(sb.from('profiles').update(patch).eq('id', id));
}

export const listFields = () => read(sb.from('fields').select('id,name').order('id')).then((r) => r.data || []);

/* ---------- رشد، رتبه، تاریخچه ---------- */
export const growth = (id) => rpcRead('growth_summary', { p_user: id });

export async function xpHistory(id, limit = 15) {
  const { data } = await read(
    sb.from('xp_events').select('id,delta,reason,kind,created_at,by:profiles!by_id(name)')
      .eq('user_id', id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit),
  );
  return data || [];
}

export const memberById = (id) => rpcRead('member_public', { p_id: id });

export async function myRank(id) {
  const m = await memberById(id);
  return m?.rank ?? null;
}

export const communityStats = () => rpcRead('community_stats');

/* ---------- اعضا (صفحه‌بندی سمت سرور؛ مهارت‌های برتر داخل همان پاسخ) ---------- */
export async function membersPage({ q = '', field = '', tier = '', sort = 'xp', offset = 0, limit = 24 }) {
  const range = tier ? tierXpRange(tier) : null;
  const d = await rpcRead('members_page', {
    p_q: normFa(q), p_field: field || '', p_lo: range ? range.lo : null, p_hi: range ? range.hi : null,
    p_sort: sort, p_limit: limit, p_offset: offset,
  });
  return { rows: d?.rows || [], total: d?.total ?? null };
}

export const leaderboardPeriod = (days, limit = 20) => rpcRead('leaderboard_period', { p_days: days, p_limit: limit });

/* ---------- گزارش‌ها ---------- */
export async function submitReport(userId, content) {
  return rpc('submit_report', { p_user: userId, p_content: content });
}

/**
 * فید گزارش‌ها (عمومی): متن گزارش برای همه‌ی اعضای واردشده دیده می‌شود.
 * وضعیت/تعداد پاسخ فقط برای صاحب گزارش و ادمینِ مجاز پر می‌شود (سمت سرور).
 */
export const reportFeed = (viewerId, { q = '', mine = false, offset = 0, limit = 15 } = {}) =>
  rpcRead('report_feed', { p_viewer: viewerId, p_q: q || '', p_mine: !!mine, p_limit: limit, p_offset: offset })
    .then((rows) => ({ rows: rows || [], total: null }));
export const myReports = (userId, offset = 0, limit = 10) => reportFeed(userId, { mine: true, offset, limit });
export const editReport = (userId, id, content) => rpc('report_edit', { p_user: userId, p_report: id, p_content: content });
export const deleteReport = (userId, id) => rpc('report_delete', { p_user: userId, p_report: id });

/** پاسخ‌های خصوصی یک گزارش: {can_reply, status, messages}. فقط صاحب گزارش و ادمینِ مجاز */
export const reportThread = (viewerId, reportId) => rpcRead('report_thread', { p_viewer: viewerId, p_report: reportId });
export const sendReportMessage = (senderId, reportId, content) =>
  rpc('send_report_message', { p_sender: senderId, p_report: reportId, p_content: content });
export const markThreadRead = (userId, reportId) => rpc('mark_thread_read', { p_user: userId, p_report: reportId });

/* ---------- پیام‌ها و اعلان‌ها (گفتگوی دوطرفه ادمین ↔ عضو) ---------- */
/** کل گفتگوی یک عضو (پیام‌های ادمین + پاسخ‌های خودش)، از قدیم به جدید */
export async function conversation(userId, limit = 150) {
  const { data } = await read(
    sb.from('admin_messages').select('id,user_id,from_id,content,created_at,read_at,reply_to,sender:profiles!from_id(name,role)')
      .eq('user_id', userId).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit),
  );
  return (data || []).reverse();
}
/** آخرین پیامی که ادمین برای عضو فرستاده (برای کارت پنل رشد) */
export async function lastAdminMessage(userId) {
  const { data } = await read(
    sb.from('admin_messages').select('id,content,created_at,read_at,sender:profiles!from_id(name)')
      .eq('user_id', userId).neq('from_id', userId).order('created_at', { ascending: false }).limit(1),
  );
  return data || [];
}
export const unread = (userId) => rpcRead('my_unread', { p_user: userId });
export const markMsgsRead = (userId) => rpc('mark_msgs_read', { p_user: userId });
export const replyAdminMessage = (userId, content, replyTo = null) =>
  rpc('reply_admin_message', { p_user: userId, p_content: content, p_reply_to: replyTo });
export const deleteAdminMessage = (actorId, msgId) => rpc('delete_admin_message', { p_actor: actorId, p_msg: msgId });

/* ---------- مدیریت ---------- */
export const adminCounts = (adminId) => rpcRead('admin_counts', { p_admin: adminId });

export async function adminReports(adminId, status, offset = 0, limit = 20, { q = '', user = null } = {}) {
  const rows = await rpcRead('admin_reports', { p_admin: adminId, p_status: status, p_limit: limit, p_offset: offset, p_q: q || '', p_user: user });
  return { rows: rows || [], total: null };
}
export const deleteReports = (adminId, ids, revoke = true) => rpc('admin_delete_reports', { p_admin: adminId, p_ids: ids, p_revoke: revoke });
export const deleteUserReports = (adminId, userId, revoke = true) => rpc('admin_delete_user_reports', { p_admin: adminId, p_user: userId, p_revoke: revoke });
export const markReviewed = (adminId, reportId) => rpc('admin_mark_reviewed', { p_admin: adminId, p_report: reportId });

const ADMIN_COLS = 'id,name,age,city,field,role,xp,supervisor_id,phone,active,created_at';
export async function adminMembers(me, { q = '', offset = 0, limit = 30 }) {
  let qb = sb.from('profiles').select(ADMIN_COLS, offset === 0 ? { count: 'exact' } : undefined);
  if (me.role !== 'super') qb = qb.eq('supervisor_id', me.id);
  const nq = normFa(q);
  if (nq) qb = qb.ilike('search_norm', `%${escLike(nq)}%`);
  const { data, count } = await read(qb.order('xp', { ascending: false }).order('created_at').order('id').range(offset, offset + limit - 1));
  return { rows: data || [], total: count };
}
export async function adminCandidates() {
  const { data } = await read(sb.from('profiles').select('id,name,role').in('role', ['admin', 'super']).order('name'));
  return data || [];
}

export const setXp = (adminId, userId, value, expected, reason) =>
  rpc('admin_set_xp', { p_admin: adminId, p_user: userId, p_new: value, p_expected: expected, p_reason: reason || '' });
export const setActivity = (adminId, userId, changes) => rpc('admin_set_activity', { p_admin: adminId, p_user: userId, p_changes: changes });
export const sendAdminMessage = (fromId, userId, content, replyTo = null) =>
  rpc('send_admin_message', { p_from: fromId, p_user: userId, p_content: content, p_reply_to: replyTo });
export const adminMarkRepliesRead = (adminId, userId) => rpc('admin_mark_replies_read', { p_admin: adminId, p_user: userId });
export async function adminInbox(adminId, { q = '', unread = false, offset = 0, limit = 20 } = {}) {
  const rows = await rpcRead('admin_inbox', { p_admin: adminId, p_q: q || '', p_unread: !!unread, p_limit: limit, p_offset: offset });
  return { rows: rows || [], total: null };
}
export const adminBroadcast = (adminId, scope, value, content) =>
  rpc('admin_broadcast', { p_admin: adminId, p_scope: scope, p_value: value || '', p_content: content });

/* دسترسی‌های بیشتر مدیران */
export const adminUpdateProfile = (adminId, userId, f) =>
  rpc('admin_update_profile', {
    p_admin: adminId, p_user: userId, p_name: fixFa(f.name), p_age: parseInt(fa2en(f.age), 10),
    p_city: fixFa(f.city), p_field: f.field || null, p_phone: fa2en(f.phone),
  });
export const adminResetPassword = (adminId, userId, password) => rpc('admin_reset_password', { p_admin: adminId, p_user: userId, p_password: password });
/** ids خالی = پاک‌کردن کل تاریخچه‌ی XP آن عضو (XP کل تغییر نمی‌کند) */
export const clearXpHistory = (adminId, userId, ids = null) => rpc('admin_clear_xp_history', { p_admin: adminId, p_user: userId, p_ids: ids });
export const claimMember = (adminId, userId) => rpc('admin_claim_member', { p_admin: adminId, p_user: userId });
export async function freeMembers({ q = '', offset = 0, limit = 30 } = {}) {
  let qb = sb.from('profiles').select(ADMIN_COLS).is('supervisor_id', null).eq('role', 'member').eq('active', true);
  const nq = normFa(q);
  if (nq) qb = qb.ilike('search_norm', `%${escLike(nq)}%`);
  const { data } = await read(qb.order('created_at', { ascending: false }).order('id').range(offset, offset + limit - 1));
  return { rows: data || [], total: null };
}
export async function auditList(adminId, offset = 0, limit = 30) {
  const rows = await rpcRead('admin_audit_list', { p_admin: adminId, p_limit: limit, p_offset: offset });
  return { rows: rows || [], total: null };
}
export const setActive = (adminId, userId, active) => rpc('admin_set_active', { p_admin: adminId, p_user: userId, p_active: active });
export const deleteUser = (adminId, userId) => rpc('super_delete_user', { p_admin: adminId, p_user: userId });

export const addSkill = (userId, name) => run(sb.from('skills').insert({ user_id: userId, name: fixFa(name), xp: 0 }));
export const saveSkill = (s) => run(sb.from('skills').update({ name: fixFa(s.name), xp: Math.max(0, parseInt(s.xp, 10) || 0) }).eq('id', s.id));
export const deleteSkill = (id) => run(sb.from('skills').delete().eq('id', id));

export const updateMember = (id, patch) => run(sb.from('profiles').update(patch).eq('id', id));

/* ---------- حوزه‌ها ---------- */
export const addField = (name) => run(sb.from('fields').insert({ name: fixFa(name) }));
export const renameField = (id, name) => run(sb.from('fields').update({ name: fixFa(name) }).eq('id', id));
export const deleteField = (id) => run(sb.from('fields').delete().eq('id', id));
export async function fieldUsage(name) {
  const { count } = await read(sb.from('profiles').select('id', { count: 'exact', head: true }).eq('field', name));
  return count || 0;
}

/* ---------- اعلان پوش (اشتراک دستگاه) ---------- */
export const pushSave = (userId, sub) =>
  rpc('push_save', { p_user: userId, p_endpoint: sub.endpoint, p_p256dh: sub.keys?.p256dh, p_auth: sub.keys?.auth });
export const pushRemove = (endpoint) => rpc('push_remove', { p_endpoint: endpoint });
