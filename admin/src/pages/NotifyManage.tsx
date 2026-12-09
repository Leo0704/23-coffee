import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { localDate } from '../utils/format';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

const NotifyManage = () => {
  const [form, setForm] = useState({ title: '', content: '', link: '', target: 'all' });
  const [users, setUsers] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [sending, setSending] = useState(false);
  // 指定用户：搜索后点选，不再让店主手打数据库 ID
  const [selected, setSelected] = useState<any[]>([]);
  const [kw, setKw] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [usersErr, setUsersErr] = useState(false);
  const { flash, node: toast } = useToast();

  const loadUsers = () => {
    adminApi.listUsers({ page: 1, pageSize: 20 }).then((d: any) => {
      setUsers(d?.list || []);
      setTotal(d?.total || 0);
      setUsersErr(false);
    }).catch(() => setUsersErr(true));
  };
  useEffect(() => { loadUsers(); }, []);

  // 输入即搜（300ms 防抖），和收银台找顾客同一套：昵称 / 手机尾号都能搜
  useEffect(() => {
    const k = kw.trim();
    if (form.target !== 'some' || !k) { setResults([]); return; }
    const t = setTimeout(() => {
      setSearching(true);
      adminApi.listUsers({ keyword: k, pageSize: 8 })
        .then((d: any) => setResults(d?.list || []))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(t);
  }, [kw, form.target]);

  const addUser = (u: any) => {
    setSelected((prev) => (prev.some((x) => x.id === u.id) ? prev : [...prev, u]));
    setKw('');
    setResults([]);
  };
  const removeUser = (id: number) => setSelected((prev) => prev.filter((x) => x.id !== id));

  const submit = async (e: any) => {
    e.preventDefault();
    if (!form.title.trim()) { flash('标题不能为空'); return; }
    if (form.target === 'some' && selected.length === 0) { flash('请先选择要发送的用户'); return; }
    // 总数没加载出来时不能群发：确认框会显示「全部 0 位用户」，容易误判
    if (form.target === 'all' && usersErr) { flash('用户总数没加载出来，请先点重试'); return; }
    // 群发没有撤回入口：发送前必须让店主看清「发给谁、多少人」
    const who = form.target === 'all' ? `全部 ${total} 位用户` : `这 ${selected.length} 位用户`;
    if (!confirm(`确认把「${form.title.trim()}」发给${who}？发出后无法撤回。`)) return;
    setSending(true);
    try {
      const res: any = await adminApi.pushNotification({
        userIds: form.target === 'all' ? undefined : selected.map((u) => u.id),
        title: form.title.trim(),
        content: form.content.trim() || undefined,
        link: form.link.trim() || undefined,
        type: 4,
      });
      flash(`已发送给 ${res?.pushed ?? 0} 位用户`);
      setForm({ title: '', content: '', link: '', target: 'all' });
      setSelected([]);
      setKw('');
      setResults([]);
    } catch (err: any) {
      flash(err?.message || '发送失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      <div className="page-title"><h2>通知管理</h2></div>
      <form className="card form-card card-flush" onSubmit={submit}>
        <div className="card-head"><h3>发送站内通知</h3></div>
        <div className="p-5">
          <div className="form-grid">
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
            <div className="form-row span-all">
              <label>指定用户</label>
              <input
                className="input w-64"
                placeholder="搜昵称 / 手机尾号，选中即可"
                value={kw}
                onChange={(e) => setKw(e.target.value)}
              />
              {selected.length > 0 && (
                <div className="row gap-1 flex-wrap mt-2">
                  {selected.map((u) => (
                    <span key={u.id} className="tag tag-success">
                      #{u.id} {u.nickname || u.phone || '顾客'}
                      <button
                        type="button"
                        className="ml-1 text-xs"
                        title="移除"
                        onClick={() => removeUser(u.id)}
                      >×</button>
                    </span>
                  ))}
                </div>
              )}
              {searching && <p className="text-3 text-xs mt-1">搜索中…</p>}
              {results.length > 0 && (
                <div className="row gap-1 flex-wrap mt-2">
                  {results.map((u: any) => (
                    <button
                      key={u.id}
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={() => addUser(u)}
                    >
                      #{u.id} {u.nickname || u.phone || '顾客'}
                    </button>
                  ))}
                </div>
              )}
              {!searching && kw.trim() && results.length === 0 && (
                <p className="text-3 text-xs mt-1">没找到，换个昵称或手机尾号试试。</p>
              )}
            </div>
          )}
          <div className="form-row"><label>标题 *</label><input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="如：本周六新品上架" /></div>
          <div className="form-row span-all"><label>内容</label><textarea rows={3} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder="通知正文（可选）" /></div>
          <div className="form-row"><label>跳转链接（可选）</label><input value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} placeholder="如：/pages/shop/shop" /></div>
          </div>
          <div className="form-actions">
            <button className="btn" type="submit" disabled={sending}>{sending ? '发送中…' : '发送通知'}</button>
          </div>
        </div>
      </form>
      {toast}
      <div className="card table-card">
        <div className="card-head"><h3>最近注册用户（可直接加入「指定用户」）</h3></div>
        {usersErr ? (
          <div className="empty-state">
            用户列表加载失败：网络或服务异常。
            <button className="btn btn-sm btn-ghost ml-2" onClick={loadUsers}>重试</button>
          </div>
        ) : (
        <table>
          <thead><tr><th>ID</th><th>昵称</th><th>角色</th><th>订单数</th><th>注册时间</th><th>操作</th></tr></thead>
          <tbody>
            {users.map((u) => {
              const picked = selected.some((x) => x.id === u.id);
              return (
                <tr key={u.id}>
                  <td>{u.id}</td>
                  <td>{u.nickname || '未设置'}</td>
                  <td>{u.role === 2 ? '管理员' : '顾客'}</td>
                  <td>{u._count?.orders ?? 0}</td>
                  <td>{localDate(u.createdAt)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={picked}
                      onClick={() => { setForm({ ...form, target: 'some' }); addUser(u); }}
                    >
                      {picked ? '已选' : '加入'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        )}
      </div>
    </div>
  );
};

export default NotifyManage;
