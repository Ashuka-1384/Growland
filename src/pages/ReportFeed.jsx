import { useState } from 'react';
import { fmt, nf } from '../db.js';
import * as api from '../api.js';
import { useDebounced, usePaged, invalidate } from '../hooks.js';
import { Avatar, Empty, Icon, LoadMore, RoleBadge, Skeleton } from '../ui.jsx';
import { Thread } from '../widgets.jsx';

const LONG = 420;

/** یک گزارش در فید عمومی. پاسخ‌ها فقط برای صاحب گزارش و ادمینِ مجاز دیده می‌شود. */
function FeedItem({ r, me, onOpenMember, onChanged, onRead }) {
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(false);
  const long = r.content.length > LONG;
  const private_ = r.mine || r.can_reply;
  return (
    <article className={'clay pad rep' + (r.mine ? ' mine-rep' : '')}>
      <div className="row between wrap">
        <div className="row">
          <Avatar name={r.user_name} size={38} />
          <div>
            <button type="button" className="linkbtn" onClick={() => onOpenMember(r.user_id)}><b>{r.mine ? 'شما' : r.user_name}</b></button>{' '}
            <RoleBadge role={r.user_role} />
            <br /><small className="muted">{[r.user_field, fmt(r.created_at)].filter(Boolean).join(' · ')}</small>
          </div>
        </div>
        <span className="row">
          {r.xp_awarded > 0 && <span className="chip">+{nf(r.xp_awarded)} XP</span>}
          {private_ && r.status && <span className={'chip ' + r.status}>{r.status === 'reviewed' ? 'بررسی شد' : 'در انتظار'}</span>}
        </span>
      </div>
      <p>{long && !full ? `${r.content.slice(0, LONG)}…` : r.content}</p>
      <div className="row wrap">
        {long && <button type="button" className="btn small ghost" onClick={() => setFull(!full)}>{full ? 'کمتر' : 'ادامه گزارش'}</button>}
        {private_ && (
          <button type="button" className="btn small ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon n="mail" size={14} /> {r.can_reply ? 'پاسخ' : 'پاسخ ادمین'}{r.replies > 0 ? ` (${nf(r.replies)})` : ''}{r.unread > 0 && <i className="dot">{nf(r.unread)}</i>}
          </button>
        )}
      </div>
      {open && private_ && <Thread report={{ id: r.id, user_id: r.user_id }} me={me} onSent={onChanged} onRead={onRead} />}
    </article>
  );
}

/* ---------- گزارش‌های همه‌ی اعضا (عمومی؛ پاسخ‌ها خصوصی) ---------- */
export default function ReportFeed({ user, onOpenMember, onRead }) {
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(false);
  const dq = useDebounced(q, 300);
  const key = `feed:${user.id}:${mine ? 1 : 0}:${dq}`;
  const paged = usePaged((offset, limit) => api.reportFeed(user.id, { q: dq, mine, offset, limit }), [dq, mine, user.id], 15, key);
  const changed = () => { invalidate('feed:'); paged.reload(); };

  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>گزارش‌ها برای همه‌ی اعضا قابل مشاهده است. پاسخ ادمین‌ها فقط برای صاحب گزارش و ادمین‌ها نمایش داده می‌شود.</p>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="فیلتر گزارش‌ها">
          <button type="button" aria-pressed={!mine} className={!mine ? 'on' : ''} onClick={() => setMine(false)}>همه‌ی گزارش‌ها</button>
          <button type="button" aria-pressed={mine} className={mine ? 'on' : ''} onClick={() => setMine(true)}>گزارش‌های من</button>
        </div>
        <div className="searchbox"><Icon n="search" size={18} /><input aria-label="جستجو در گزارش‌ها" placeholder="جستجوی نام عضو یا متن گزارش..." value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      {paged.items.length === 0 && paged.loading && <Skeleton rows={3} />}
      {paged.items.length === 0 && !paged.loading && !paged.error && <Empty icon="file" text={dq ? 'گزارشی پیدا نشد.' : 'هنوز گزارشی ثبت نشده است.'} />}
      {paged.items.map((r) => <FeedItem key={r.id} r={r} me={user} onOpenMember={onOpenMember} onChanged={changed} onRead={onRead} />)}
      <LoadMore paged={paged} />
    </div>
  );
}
