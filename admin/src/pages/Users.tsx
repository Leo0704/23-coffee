import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Modal from '../components/Modal';
import Pager from '../components/Pager';
import StatusTag from '../components/StatusTag';
import { useToast } from '../components/Toast';

const PAGE_SIZE = 20;

const fmtDate = (v: any, withTime = false) => (v ? String(v).slice(0, withTime ? 16 : 10) : '—');

const UserDetail = ({ userId, onClose }: { userId: number; onClose: () => void }) => {
  const [tab, setTab] = useState('overview');
  const [detail, setDetail] = useState<any>(null);
  const [orders, setOrders] = useState<any>({ list: [], total: 0 });
  const [ordersPage, setOrdersPage] = useState(1);

  const load = () => {
    adminApi.getUser(userId).then(setDetail).catch(() => {});
    adminApi.getUserOrders(userId, { page: 1, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
  };
  useEffect(() => { load(); }, [userId]);
  useEffect(() => {
    if (tab === 'orders') adminApi.getUserOrders(userId, { page: ordersPage, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
  }, [tab, ordersPage]);

  const u = detail || {};
  return (
    <Modal open title={`用户详情 · ${u.nickname || `用户 ${userId}`}`} onClose={onClose} width={860}>
          <div className="row mb-4">
            {['overview', 'orders'].map((t) => (
              <button key={t} className={`btn btn-sm ${tab === t ? '' : 'btn-ghost'}`} onClick={() => { setTab(t); setOrdersPage(1); }}>
                {{ overview: '概览', orders: '订单' }[t]}
              </button>
            ))}
          </div>

          {tab === 'overview' && (
            <div className="desc-grid">
              <div className="desc-item"><span>用户 ID</span><b>{u.id}</b></div>
              <div className="desc-item"><span>昵称</span><b>{u.nickname || '未设置'}</b></div>
              <div className="desc-item"><span>手机号</span><b>{u.phone || '未绑定'}</b></div>
              <div className="desc-item"><span>角色</span><b>{u.role === 2 ? '管理员' : '顾客'}</b></div>
              <div className="desc-item"><span>累计实付</span><b>{money(u.paidAmountTotal)}</b></div>
              <div className="desc-item"><span>注册时间</span><b>{fmtDate(u.createdAt, true)}</b></div>
              <div className="desc-item"><span>最近登录</span><b>{fmtDate(u.lastLoginAt, true)}</b></div>
              <div className="desc-item"><span>订单数</span><b>{u.orderCount ?? 0}</b></div>
              <div className="desc-item"><span>收货地址</span><b>{u.addressCount ?? 0} 个</b></div>
            </div>
          )}

          {tab === 'orders' && (
            <>
              <table>
                <thead><tr><th>订单号</th><th>状态</th><th>金额</th><th>取货日期</th><th>下单时间</th></tr></thead>
                <tbody>
                  {(orders.list || []).map((o: any) => (
                    <tr key={o.id}>
                      <td>{o.orderNo}</td>
                      <td><StatusTag status={o.status} /></td>
                      <td>{money(o.finalAmount)}</td>
                      <td>{fmtDate(o.pickupDate)}</td>
                      <td className="whitespace-nowrap">{fmtDate(o.createdAt, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {orders.total > PAGE_SIZE && <Pager page={ordersPage} total={orders.total} hasMore={ordersPage * PAGE_SIZE < orders.total} onChange={setOrdersPage} />}
            </>
          )}
    </Modal>
  );
};

const Users = () => {
  const [list, setList] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [kwInput, setKwInput] = useState('');
  const [sp, setSp] = useSearchParams();
  const qid = Number(sp.get('id'));
  const [viewId, setViewId] = useState<number | null>(Number.isInteger(qid) && qid > 0 ? qid : null);
  const openUser = (id: number) => {
    setViewId(id);
    const next = new URLSearchParams(sp);
    next.set('id', String(id));
    setSp(next, { replace: true });
  };
  const closeUser = () => {
    setViewId(null);
    const next = new URLSearchParams(sp);
    next.delete('id');
    setSp(next, { replace: true });
  };
  // 手动新增顾客档案
  const [createOpen, setCreateOpen] = useState(false);
  const [cNick, setCNick] = useState('');
  const [cPhone, setCPhone] = useState('');
  const { flash, node: toast } = useToast();
  const [creating, setCreating] = useState(false);

  const doCreate = async () => {
    if (!cNick.trim() || !cPhone.trim()) { flash('昵称和手机号都要填'); return; }
    setCreating(true);
    try {
      await adminApi.createUser({ nickname: cNick.trim(), phone: cPhone.trim() });
      flash('已建档');
      setCreateOpen(false); setCNick(''); setCPhone('');
      load();
    } catch (e: any) {
      flash(e?.message || '建档失败');
    } finally {
      setCreating(false);
    }
  };

  const load = () => {
    adminApi.listUsers({ keyword: keyword || undefined, page, pageSize: PAGE_SIZE }).then((d: any) => {
      setList(d?.list || []);
      setTotal(d?.total || 0);
    }).catch(() => {});
  };
  useEffect(() => { load(); }, [keyword, page]);

  const search = () => { setKeyword(kwInput.trim()); setPage(1); };

  return (
    <div>
      <div className="page-title">
        <h2>用户管理</h2>
        <button className="btn" onClick={() => setCreateOpen(true)}>+ 新增顾客</button>
      </div>
      <p className="text-3 mt-0 -mb-2">查看顾客档案与订单；到店顾客建档，点右上角「新增顾客」。</p>
      <div className="card table-card">
        <div className="card-head">
          <span className="text-3">共 {total} 位用户</span>
          <div className="row">
            <input className="input w-48" placeholder="搜昵称 / 手机号" value={kwInput} onChange={(e) => setKwInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <button className="btn" onClick={search}>搜索</button>
          </div>
        </div>
        <table>
          <thead><tr><th>ID</th><th>用户</th><th>手机号</th><th>累计实付</th><th>订单数</th><th>注册时间</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((u) => (
              <tr key={u.id}>
                <td>{u.id}</td>
                <td>
                  <div className="row">
                    {u.avatar
                      ? <img src={u.avatar} alt="" className="w-7 h-7 rounded-full object-cover" />
                      : <span className="avatar">{String(u.nickname || '客')[0]}</span>}
                    <span>{u.nickname || `用户 ${u.id}`}</span>
                  </div>
                </td>
                <td className="whitespace-nowrap">{u.phone || '—'}</td>
                <td>{money(u.paidAmountAccum)}</td>
                <td>{u._count?.orders ?? 0}</td>
                <td className="whitespace-nowrap">{fmtDate(u.createdAt)}</td>
                <td><button className="btn btn-sm" onClick={() => openUser(u.id)}>查看</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">暂无用户</div>}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
      {viewId != null && <UserDetail userId={viewId} onClose={closeUser} />}
      {toast}
      <Modal
        open={createOpen}
        title="新增顾客"
        onClose={() => setCreateOpen(false)}
        width={380}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setCreateOpen(false)} disabled={creating}>取消</button>
          <button className="btn btn-sm" onClick={doCreate} disabled={creating}>{creating ? '建档中…' : '确认建档'}</button>
        </>}
      >
        <div>
          <div className="form-row"><label>昵称 *</label><input value={cNick} onChange={(e) => setCNick(e.target.value)} placeholder="顾客怎么称呼" /></div>
          <div className="form-row"><label>手机号 *</label><input value={cPhone} onChange={(e) => setCPhone(e.target.value)} placeholder="11 位手机号（顾客主身份，必填）" /></div>
          <p className="text-3 mt-0">建档必须留手机号：收银台可按尾号找到他；日后他微信登录绑同号会自动认回（不重复建档）。若该手机号已建档会提示，请直接搜索选择。</p>
        </div>
      </Modal>
    </div>
  );
};

export default Users;
