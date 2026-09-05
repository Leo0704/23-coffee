import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import Select from '../components/Select';

const NotifyManage = () => {
  const [form, setForm] = useState({ title: '', content: '', link: '', userIds: '', target: 'all' });
  const [users, setUsers] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [sending, setSending] = useState(false);
  const [hint, setHint] = useState('');

  const loadUsers = () => {
    adminApi.listUsers({ page: 1, pageSize: 20 }).then((d: any) => {
      setUsers(d?.list || []);
      setTotal(d?.total || 0);
    }).catch(() => {});
  };
  useEffect(() => { loadUsers(); }, []);

  const flash = (msg: string) => {
    setHint(msg);
    setTimeout(() => setHint(''), 3000);
  };

  const submit = async (e: any) => {
    e.preventDefault();
    if (!form.title.trim()) { flash('标题不能为空'); return; }
    const userIds = form.target === 'all'
      ? undefined
      : String(form.userIds).split(/[,，\s]+/).map((s) => Number(s)).filter((n) => Number.isInteger(n) && n > 0);
    if (form.target === 'some' && (!userIds || userIds.length === 0)) { flash('请填写要发送的用户ID'); return; }
    setSending(true);
    try {
      const res: any = await adminApi.pushNotification({
        userIds,
        title: form.title.trim(),
        content: form.content.trim() || undefined,
        link: form.link.trim() || undefined,
        type: 5,
      });
      flash(`已发送给 ${res?.pushed ?? 0} 位用户`);
      setForm({ title: '', content: '', link: '', userIds: '', target: 'all' });
    } catch (err: any) {
      flash(err?.message || '发送失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>通知管理</h2></div>
      <form className="card form-card" onSubmit={submit}>
        <div className="card-head"><h3>发送站内通知</h3></div>
        <div className="p-5">
          <div className="form-row">
            <label>发送给</label>
            <Select
              value={form.target}
              onChange={(v) => setForm({ ...form, target: v })}
              options={[
                { value: 'all', label: `全部用户（共 ${total} 位）` },
                { value: 'some', label: '指定用户' },
              ]}
              aria-label="发送给"
            />
          </div>
          {form.target === 'some' && (
            <div className="form-row">
              <label>用户 ID（逗号分隔，见下方列表）</label>
              <input value={form.userIds} onChange={(e) => setForm({ ...form, userIds: e.target.value })} placeholder="如：3,5,12" />
            </div>
          )}
          <div className="form-row"><label>标题 *</label><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="如：本周六新品上架" /></div>
          <div className="form-row"><label>内容</label><textarea rows={3} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder="通知正文（可选）" /></div>
          <div className="form-row"><label>跳转链接（可选）</label><input value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} placeholder="如：/pages/shop/shop" /></div>
          <div className="form-actions">
            <button className="btn" type="submit" disabled={sending}>{sending ? '发送中…' : '发送通知'}</button>
            {hint && <span className="text-3 self-center">{hint}</span>}
          </div>
        </div>
      </form>
      <div className="card table-card mt-6">
        <div className="card-head"><h3>最近注册用户（前 20 位，用户 ID 用于指定发送）</h3></div>
        <table>
          <thead><tr><th>ID</th><th>昵称</th><th>角色</th><th>订单数</th><th>注册时间</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.id}</td>
                <td>{u.nickname || '未设置'}</td>
                <td>{u.role === 2 ? '管理员' : '顾客'}</td>
                <td>{u._count?.orders ?? 0}</td>
                <td>{String(u.createdAt || '').slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default NotifyManage;
