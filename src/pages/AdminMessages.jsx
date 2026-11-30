import { Chat } from '../widgets.jsx';

/* ---------- گفتگو با ادمین: عضو پیام‌های ادمین را می‌بیند و می‌تواند پاسخ دهد ---------- */
export default function AdminMessages({ user, onRead }) {
  return (
    <div>
      <div className="pagehead"><h2>پیام ادمین</h2></div>
      <div className="clay pad">
        <Chat me={user} userId={user.id} mode="member" onRead={onRead} />
      </div>
    </div>
  );
}
