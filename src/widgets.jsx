import { useEffect, useMemo, useRef, useState } from 'react';
import { ACHIEVEMENTS, LEVEL_XP, REPORT_XP, MAX_MSG_CHARS, level, xpInto, xpToNext, streakOf, last7, nextTier, tierOf, fmt, nf, today as serverToday } from './db.js';
import * as api from './api.js';
import { useAction, useLive, useQuery, invalidate } from './hooks.js';
import { Avatar, Bars, Empty, ErrorState, Heatmap, Icon, Radar, RoleBadge, Ring, Skeleton, Tile, XpBar } from './ui.jsx';

/* ---------- تاریخچه XP ---------- */
function XpHistory({ user }) {
  const { data, error, reload } = useQuery(`xph:${user.id}:${user.xp}`, () => api.xpHistory(user.id, 10), { stale: 15000 });
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <Skeleton rows={2} height={56} />;
  if (!data.length) return <Empty icon="zap" text="هنوز تغییری در XP ثبت نشده است." />;
  return (
    <ul className="xplist">
      {data.map((e) => (
        <li key={e.id} className="row between">
          <div><b>{e.reason || 'تغییر XP'}</b><br /><small className="muted">{fmt(e.created_at)}{e.by?.name && e.kind === 'admin' ? ` · توسط ${e.by.name}` : ''}</small></div>
          <span className={e.delta >= 0 ? 'ok' : 'neg'} dir="ltr">{e.delta >= 0 ? '+' : '−'}{nf(Math.abs(e.delta))} XP</span>
        </li>
      ))}
    </ul>
  );
}

/* ---------- چالش‌های هفتگی (از فعالیت ۷ روز اخیر محاسبه می‌شود) ---------- */
function WeeklyMissions({ activeDays, reports, streak }) {
  const items = [
    ['۵ روز فعالیت در ۷ روز اخیر', activeDays, 5],
    ['۷ گزارش امتیازدار در ۷ روز اخیر', reports, 7],
    ['زنجیره‌ی فعالیت ۷ روزه', streak, 7],
  ];
  return (
    <div className="clay pad missions">
      <h3>چالش‌های هفتگی</h3>
      {items.map(([label, cur, max]) => {
        const done = cur >= max;
        return (
          <div key={label} className={'mission' + (done ? ' done' : '')}>
            <div className="row between"><span>{done && <Icon n="check" size={14} />} {label}</span><small className={done ? 'ok' : 'muted'}>{nf(Math.min(cur, max))} از {nf(max)}</small></div>
            <XpBar value={Math.min(cur, max)} max={max} height={10} label={label} />
          </div>
        );
      })}
    </div>
  );
}

/* ---------- نمایش رشد یک نفر ---------- */
export function Growth({ user, mine, go }) {
  const { data, error, reload } = useQuery(`growth:${user.id}:${user.xp}`, () => api.growth(user.id), { stale: 15000 });
  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <div className="skeleton" />;

  const { skills, acts, streak, longest } = data;
  const today = data.today || serverToday();
  const week = last7(today).reduce((t, d) => t + (acts.find((a) => a.day === d.day)?.count || 0), 0);
  const maxSk = Math.max(...skills.map((s) => s.xp), 1);
  // دستاوردها فقط از «گزارش‌های امتیازدار» حساب می‌شوند (همان تعریفی که streak و نمودار دارند)
  const stats = { xp: user.xp, level: level(user.xp), streak: streak ?? streakOf(acts, today), skills: skills.length, reports: data.valid_reports, maxSkill: Math.max(0, ...skills.map((s) => s.xp)) };
  const done = ACHIEVEMENTS.filter((a) => a.ok(stats)).length;
  const todayCount = acts.find((a) => a.day === today)?.count || 0;
  const activeDays = last7(today).filter((d) => (acts.find((a) => a.day === d.day)?.count || 0) > 0).length;

  return (
    <div>
      <div className="tiles">
        <Tile icon="zap" label="مجموع XP" value={nf(user.xp)} />
        <Tile icon="flame" label="روز فعالیت پیوسته" value={nf(stats.streak)} sub={longest > stats.streak ? `بهترین: ${nf(longest)} روز` : undefined} />
        <Tile icon="trend" label="فعالیت این هفته" value={nf(week)} />
        <Tile icon="file" label="گزارش‌ها" value={nf(data.reports)} sub={`${nf(data.valid_reports)} امتیازدار`} />
      </div>
      {mine && (
        <div className={'clay quest ' + (todayCount ? 'done' : '')}>
          <div className="quest-i"><Icon n={todayCount ? 'check' : 'target'} size={24} /></div>
          <div className="grow"><b>{todayCount ? 'هدف امروز محقق شد' : 'هدف امروز: ثبت یک گزارش امتیازدار'}</b>
            <p className="muted">{todayCount ? `فعالیت امروز ثبت شده است. زنجیره فعالیت شما ${nf(stats.streak)} روز است.` : `برای حفظ زنجیره فعالیت و دریافت ${nf(REPORT_XP)} XP، گزارش امروز را ثبت کنید.`}</p></div>
          {!todayCount && go && <button type="button" className="btn small" onClick={() => go('report')}>ارسال گزارش</button>}
        </div>
      )}
      {mine && <WeeklyMissions activeDays={activeDays} reports={week} streak={stats.streak} />}
      <div className="grid2">
        <div className="clay-in"><h3>نمودار راداری مهارت‌ها</h3><Radar skills={skills} /></div>
        <div className="clay-in"><h3>فعالیت هفتگی</h3><Bars acts={acts} today={today} /></div>
      </div>
      <div className="clay-in">
        <h3>مهارت‌ها</h3>
        {skills.length === 0 && <Empty text="هنوز مهارتی ثبت نشده است. مهارت‌ها توسط ادمین تنظیم می‌شوند." />}
        {skills.map((s) => (
          <div key={s.id} className="skill">
            <div className="row between"><b>{s.name}</b><small className="muted">{nf(s.xp)} XP</small></div>
            <XpBar value={s.xp} max={maxSk} height={10} label={`مهارت ${s.name}`} />
          </div>
        ))}
      </div>
      <div className="clay-in"><h3>نقشه فعالیت ۱۲ هفته اخیر</h3><Heatmap acts={acts} today={today} /></div>
      <div className="clay-in">
        <div className="row between"><h3>دستاوردها</h3><span className="chip">{nf(done)} از {nf(ACHIEVEMENTS.length)}</span></div>
        <div className="ach">
          {ACHIEVEMENTS.map((a) => (
            <div key={a.id} className={'ach-i ' + (a.ok(stats) ? 'on' : '')} title={a.desc}>
              <div className="ach-e"><Icon n={a.icon} size={24} /></div><b>{a.name}</b><small>{a.desc}</small>
              <span className="sr">{a.ok(stats) ? 'کسب شده' : 'کسب نشده'}</span>
            </div>
          ))}
        </div>
      </div>
      {mine && <div className="clay-in"><h3>تاریخچه XP</h3><XpHistory user={user} /></div>}
    </div>
  );
}

/* ---------- پروفایل عمومی یک عضو (وقتی روی کارتش کلیک می‌شود) ---------- */
export function MemberProfile({ m }) {
  const lv = level(m.xp), t = tierOf(lv), nt = nextTier(lv);
  return (
    <div>
      <div className="mp-head" style={{ '--tc': t.c, '--tg': t.g }}>
        <Ring value={xpInto(m.xp)} max={LEVEL_XP} size={140} stroke={8}>
          <Avatar name={m.name} size={100} t={t} />
        </Ring>
        <div className="grow">
          <small className="tier en">{t.en}</small>
          <h2 className="mp-name">{m.name} <RoleBadge role={m.role} /></h2>
          <div className="tier-name">{t.name}</div>
          <p className="muted">{[m.field, m.city, m.age ? `${nf(m.age)} ساله` : ''].filter(Boolean).join(' · ') || '—'}</p>
          <div className="row wrap">
            <span className="chip big-chip"><span className="en">LV</span> {nf(lv)}</span>
            {m.rank && <span className="chip"><Icon n="trophy" size={14} /> رتبه {nf(m.rank)}</span>}
            <span className="chip"><Icon n="zap" size={14} /> {nf(m.xp)} XP</span>
          </div>
        </div>
      </div>
      <XpBar value={xpInto(m.xp)} label="پیشرفت تا لول بعد" />
      <small className="muted">
        {nf(xpToNext(m.xp))} XP تا لول {nf(lv + 1)}{nt ? ` · ${nf(nt.min - lv)} لول تا رتبه «${nt.name}»` : ' · به بالاترین رتبه رسیده است'}
      </small>
      <Growth user={m} />
    </div>
  );
}

/* ---------- پاسخ‌های خصوصی روی گزارش ----------
 * فقط صاحب گزارش و ادمینِ مجاز این بخش را می‌بینند (سرور بقیه را رد می‌کند).
 * فقط ادمین/سوپر ادمینِ مجاز می‌تواند پاسخ بنویسد؛ صاحب گزارش فقط می‌خواند.
 */
export function Thread({ report, me, onSent, onRead }) {
  const { data, error, reload } = useQuery(`thread:${report.id}`, () => api.reportThread(me.id, report.id), { stale: 0 });
  const [text, setText] = useState('');
  const [run, busy] = useAction();
  const mineReport = me.id === report.user_id;
  const msgs = data?.messages;
  const canReply = !!data?.can_reply;

  // پاسخ‌های جدید (polling سبک؛ فقط وقتی این بخش باز است)
  useLive({ every: 30000, onTick: reload });

  // صاحب گزارش با باز کردن پاسخ‌ها، آن‌ها را «خوانده‌شده» می‌کند
  const count = msgs?.length || 0;
  useEffect(() => {
    if (!mineReport || !count) return;
    api.markThreadRead(me.id, report.id).then(() => { invalidate('feed:'); onRead && onRead(); }).catch(() => {});
  }, [mineReport, count, me.id, report.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    const ok = await run(() => api.sendReportMessage(me.id, report.id, body));
    if (ok) {
      setText('');
      invalidate('admin-reports');
      invalidate('feed:');
      reload();
      onSent && onSent();
    }
  };

  return (
    <div className="thread">
      {error && !msgs && <ErrorState error={error} onRetry={reload} />}
      {!msgs && !error && <Skeleton rows={1} height={48} />}
      {msgs && (
        <div role="log" aria-live="polite" aria-label="پاسخ‌های ادمین">
          {msgs.length === 0 && <small className="muted">{mineReport ? 'هنوز پاسخی از ادمین ثبت نشده است.' : 'هنوز پاسخی ثبت نشده است.'}</small>}
          {msgs.map((m) => (
            <div key={m.id} className={'msg ' + (m.sender_id === me.id ? 'mine' : '')}>
              <b>{m.sender_name}</b><p>{m.content}</p><small className="muted">{fmt(m.created_at)}</small>
            </div>
          ))}
        </div>
      )}
      {msgs && canReply && (
        <div className="row">
          <input
            value={text} maxLength={MAX_MSG_CHARS} disabled={busy} aria-label="متن پاسخ"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && send()}
            placeholder="پاسخ شما (فقط برای صاحب گزارش و ادمین‌ها نمایش داده می‌شود)..."
          />
          <button type="button" className="btn small" onClick={send} disabled={busy || !text.trim()} aria-label="ارسال پاسخ"><Icon n="send" size={16} /></button>
        </div>
      )}
      {msgs && !canReply && mineReport && <small className="muted">پاسخ‌ها فقط برای شما و ادمین‌ها نمایش داده می‌شود. برای گفتگوی بیشتر از بخش «پیام» استفاده کنید.</small>}
    </div>
  );
}

/* ---------- گفتگوی مستقیم ادمین ↔ عضو ----------
 * mode='member': عضو پیام‌های ادمین را می‌بیند و پاسخ می‌دهد.
 * mode='admin' : ادمین گفتگوی یک عضو را می‌بیند، پیام می‌فرستد و وضعیت «خوانده‌شد» را می‌بیند.
 */
const clipText = (t, n = 90) => (t.length > n ? `${t.slice(0, n)}…` : t);

export function Chat({ me, userId, mode = 'member', onRead, onChange }) {
  const admin = mode === 'admin';
  const { data: msgs, error, reload } = useQuery(`conv:${userId}`, () => api.conversation(userId), { stale: 0 });
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [run, busy] = useAction();
  const logRef = useRef(null);
  const marking = useRef(false);

  useLive({ every: 30000, onTick: reload });

  const list = useMemo(() => msgs || [], [msgs]);
  const byId = useMemo(() => new Map(list.map((m) => [m.id, m])), [list]);
  // پیام‌هایی که طرف مقابل فرستاده و هنوز خوانده نشده‌اند
  const unreadCount = list.filter((m) => !m.read_at && (admin ? m.from_id === userId : m.from_id !== userId)).length;
  const hasAdminMsg = list.some((m) => m.from_id !== userId);
  const lastThree = list.slice(-3);
  const limited = !admin && lastThree.length === 3 && lastThree.every((m) => m.from_id === userId);

  useEffect(() => {
    if (!unreadCount || marking.current) return;
    marking.current = true;
    // علامت «خوانده‌شد» کار پس‌زمینه است؛ شکستش گفتگو را مختل نمی‌کند و در تلاش بعدی دوباره امتحان می‌شود
    (admin ? api.adminMarkRepliesRead(me.id, userId) : api.markMsgsRead(userId))
      .then(() => { invalidate('lastmsg:'); reload(); onRead && onRead(); })
      .catch(() => {})
      .finally(() => { marking.current = false; });
  }, [unreadCount, admin, me.id, userId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [list.length]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    const ok = await run(() => (admin
      ? api.sendAdminMessage(me.id, userId, body, replyTo?.id ?? null)
      : api.replyAdminMessage(me.id, body, replyTo?.id ?? null)));
    if (ok) {
      setText('');
      setReplyTo(null);
      invalidate('lastmsg:');
      reload();
      onChange && onChange();
    }
  };
  const remove = async (m) => {
    if (!window.confirm('این پیام حذف شود؟ برای طرف مقابل هم حذف می‌شود.')) return;
    if (await run(() => api.deleteAdminMessage(me.id, m.id), { ok: 'پیام حذف شد' })) {
      if (replyTo?.id === m.id) setReplyTo(null);
      invalidate('lastmsg:');
      reload();
      onChange && onChange();
    }
  };

  return (
    <div className="chat">
      {error && !msgs && <ErrorState error={error} onRetry={reload} />}
      {!msgs && !error && <Skeleton rows={3} height={64} />}
      {msgs && (
        <div className="chatlog" ref={logRef} role="log" aria-live="polite" aria-label="گفتگو">
          {list.length === 0 && <Empty icon="mail" text={admin ? 'هنوز پیامی ارسال نشده است. اولین پیام را بفرستید.' : 'پیامی وجود ندارد.'} />}
          {list.map((m) => {
            const mine = m.from_id === me.id;
            const q = m.reply_to ? byId.get(m.reply_to) : null;
            const canDelete = admin || mine;
            return (
              <div key={m.id} className={'bubble' + (mine ? ' mine' : '') + (!mine && !m.read_at && !admin ? ' unread' : '')}>
                <div className="row between">
                  <b>{mine ? 'شما' : m.sender?.name || 'ادمین'}</b>
                  <small className="muted">{fmt(m.created_at)}</small>
                </div>
                {m.reply_to && (
                  <div className="quote">{q ? <><b>{q.from_id === me.id ? 'شما' : q.sender?.name}:</b> {clipText(q.content)}</> : <span className="muted">پاسخ به پیام قبلی</span>}</div>
                )}
                <p>{m.content}</p>
                <div className="row between">
                  <span className="row">
                    {!mine && <button type="button" className="btn small ghost" onClick={() => setReplyTo(m)}>پاسخ</button>}
                    {canDelete && <button type="button" className="btn small ghost" onClick={() => remove(m)} disabled={busy} aria-label="حذف پیام"><Icon n="trash" size={14} /></button>}
                  </span>
                  {mine && <small className={'receipt' + (m.read_at ? ' seen' : '')}>{m.read_at ? '✓✓ خوانده شد' : '✓ ارسال شد'}</small>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {msgs && !admin && !hasAdminMsg && <small className="muted">پس از اینکه ادمین برای شما پیام بفرستد، می‌توانید پاسخ دهید.</small>}
      {msgs && !admin && hasAdminMsg && limited && <small className="muted">پیام‌های پیاپی شما ارسال شد؛ منتظر پاسخ ادمین بمانید.</small>}
      {msgs && (admin || (hasAdminMsg && !limited)) && (
        <div className="chat-compose">
          {replyTo && (
            <div className="quote row between">
              <span>پاسخ به {replyTo.from_id === me.id ? 'پیام خودتان' : replyTo.sender?.name}: {clipText(replyTo.content, 60)}</span>
              <button type="button" className="btn small ghost" onClick={() => setReplyTo(null)} aria-label="لغو پاسخ"><Icon n="close" size={14} /></button>
            </div>
          )}
          <div className="row">
            <textarea
              rows="2" value={text} maxLength={MAX_MSG_CHARS} disabled={busy} aria-label={admin ? 'متن پیام' : 'متن پاسخ'}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
              placeholder={admin ? 'پیام برای عضو... (Enter = ارسال)' : 'پاسخ شما... (Enter = ارسال)'}
            />
            <button type="button" className="btn small" onClick={send} disabled={busy || !text.trim()} aria-label="ارسال"><Icon n="send" size={16} /></button>
          </div>
        </div>
      )}
    </div>
  );
}
