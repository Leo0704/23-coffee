import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import Pager from '../components/Pager';
import StatusTag from '../components/StatusTag';

const PAGE_SIZE = 20;

const pointTypeName = (t: number) => ['', '注册赠送', '消费获得', '兑换咖啡', '退款扣回', '过期清零'][t] || t;
const couponTypeName = (t: number) => ['', '满减券', '无门槛券', '兑换码', '免单券', '折扣券'][t] || t;
const couponStatusName = (s: number) => ['', '未使用', '已使用', '已过期', '已作废'][s] || s;

const fmtDate = (v: any, withTime = false) => (v ? String(v).slice(0, withTime ? 16 : 10) : '—');

const UserDetail = ({ userId, onClose }: { userId: number; onClose: () => void }) => {
  const [tab, setTab] = useState('overview');
  const [detail, setDetail] = useState<any>(null);
  const [points, setPoints] = useState<any>({ list: [], total: 0 });
  const [pointsPage, setPointsPage] = useState(1);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [issueTpl, setIssueTpl] = useState('');
  const [issueHint, setIssueHint] = useState('');
  const [orders, setOrders] = useState<any>({ list: [], total: 0 });
  const [ordersPage, setOrdersPage] = useState(1);

  const load = () => {
    adminApi.getUser(userId).then(setDetail).catch(() => {});
    adminApi.getUserPoints(userId, { page: 1, pageSize: PAGE_SIZE }).then(setPoints).catch(() => {});
    adminApi.getUserCoupons(userId).then((d: any) => setCoupons(d || [])).catch(() => {});
    adminApi.listCoupons().then((d: any) => setTemplates((d || []).filter((c: any) => c.isActive))).catch(() => {});
    adminApi.getUserOrders(userId, { page: 1, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
  };
  useEffect(() => { load(); }, [userId]);
  useEffect(() => {
    if (tab === 'points') adminApi.getUserPoints(userId, { page: pointsPage, pageSize: PAGE_SIZE }).then(setPoints).catch(() => {});
    if (tab === 'orders') adminApi.getUserOrders(userId, { page: ordersPage, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
  }, [tab, pointsPage, ordersPage]);

  const u = detail || {};
  return (
    <div className="picker-mask" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="picker-card" style={{ width: 860 }}>
        <div className="picker-head">
          <span className="picker-title">用户详情 · {u.nickname || `用户 ${userId}`}</span>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>关闭</button>
        </div>
        <div className="picker-body">
          <div className="row mb-4">
            {['overview', 'points', 'coupons', 'orders'].map((t) => (
              <button key={t} className={`btn btn-sm ${tab === t ? '' : 'btn-ghost'}`} onClick={() => { setTab(t); setPointsPage(1); setOrdersPage(1); }}>
                {{ overview: '概览', points: '积分明细', coupons: '优惠券', orders: '订单' }[t]}
              </button>
            ))}
          </div>

          {tab === 'overview' && (
            <div className="desc-grid">
              <div className="desc-item"><span>用户 ID</span><b>{u.id}</b></div>
              <div className="desc-item"><span>昵称</span><b>{u.nickname || '未设置'}</b></div>
              <div className="desc-item"><span>角色</span><b>{u.role === 2 ? '管理员' : '顾客'}</b></div>
              <div className="desc-item"><span>积分余额</span><b className="text-brand-main">{u.points ?? '—'} 分</b></div>
              <div className="desc-item"><span>累计实付</span><b>{money(u.paidAmountTotal)}</b></div>
              <div className="desc-item"><span>生日</span><b>{fmtDate(u.birthday)}</b></div>
              <div className="desc-item"><span>邀请码</span><b>{u.invitationCode}</b></div>
              <div className="desc-item"><span>邀请人</span><b>{u.inviter ? `${u.inviter.nickname || '用户'}（ID ${u.inviter.id}）` : '无'}</b></div>
              <div className="desc-item"><span>注册时间</span><b>{fmtDate(u.createdAt, true)}</b></div>
              <div className="desc-item"><span>最近登录</span><b>{fmtDate(u.lastLoginAt, true)}</b></div>
              <div className="desc-item"><span>订单数</span><b>{u.orderCount ?? 0}</b></div>
              <div className="desc-item"><span>优惠券</span><b>{u.couponCount ?? 0} 张</b></div>
              <div className="desc-item"><span>收货地址</span><b>{u.addressCount ?? 0} 个</b></div>
            </div>
          )}

          {tab === 'points' && (
            <table>
              <thead><tr><th>时间</th><th>类型</th><th>积分</th><th>说明</th></tr></thead>
              <tbody>
                {(points.list || []).map((p: any) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap">{fmtDate(p.createdAt, true)}</td>
                    <td>{pointTypeName(p.type)}</td>
                    <td className={p.amount > 0 ? 'text-emerald-600' : 'text-brand-error'}>
                      {p.amount > 0 ? `+${p.amount}` : p.amount}
                    </td>
                    <td className="text-3">{p.remark || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'coupons' && (
            <>
            <div className="row mb-3">
              <select className="input" value={issueTpl} onChange={(e) => setIssueTpl(e.target.value)}>
                <option value="">选择一张券补发…</option>
                {templates.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button className="btn btn-sm" onClick={async () => {
                if (!issueTpl) return;
                try {
                  const res: any = await adminApi.issueCoupon(Number(issueTpl), [userId]);
                  setIssueHint(res?.issued ? '已补发' : (res?.skipped?.[0]?.reason || '未发放'));
                  adminApi.getUserCoupons(userId).then((d: any) => setCoupons(d || [])).catch(() => {});
                  setTimeout(() => setIssueHint(''), 2500);
                } catch (e: any) {
                  setIssueHint(e?.message || '发放失败');
                }
              }}>补发一张</button>
              {issueHint && <span className="text-3">{issueHint}</span>}
            </div>
            <table>
              <thead><tr><th>券名</th><th>类型</th><th>面额</th><th>状态</th><th>有效期</th><th>获得时间</th></tr></thead>
              <tbody>
                {coupons.map((c: any) => (
                  <tr key={c.id}>
                    <td>{c.coupon?.name}</td>
                    <td>{couponTypeName(c.coupon?.type)}</td>
                    <td>{c.coupon?.type === 5 ? `${(Number(c.coupon?.discountRate) * 10).toFixed(1)} 折` : money(c.coupon?.discountCents)}</td>
                    <td>{couponStatusName(c.status)}</td>
                    <td className="whitespace-nowrap">{fmtDate(c.validFrom)} ~ {fmtDate(c.validTo)}</td>
                    <td className="whitespace-nowrap">{fmtDate(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </>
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
        </div>
      </div>
    </div>
  );
};

const Users = () => {
  const [list, setList] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [kwInput, setKwInput] = useState('');
  const [viewId, setViewId] = useState<number | null>(null);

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
        <h2>用户与会员</h2>
        <span className="text-3">查看用户积分、生日、优惠券与订单，处理"积分不对/券没到"类客诉</span>
      </div>
      <div className="card table-card">
        <div className="card-head">
          <span className="text-3">共 {total} 位用户</span>
          <div className="row">
            <input className="input w-48" placeholder="搜昵称 / 邀请码" value={kwInput} onChange={(e) => setKwInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <button className="btn" onClick={search}>搜索</button>
          </div>
        </div>
        <table>
          <thead><tr><th>ID</th><th>用户</th><th>积分</th><th>累计实付</th><th>生日</th><th>订单数</th><th>注册时间</th><th>操作</th></tr></thead>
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
                <td><b className="text-brand-main">{u.points ?? 0}</b></td>
                <td>{money(u.paidAmountAccum)}</td>
                <td>{fmtDate(u.birthday)}</td>
                <td>{u._count?.orders ?? 0}</td>
                <td className="whitespace-nowrap">{fmtDate(u.createdAt)}</td>
                <td><button className="btn btn-sm" onClick={() => setViewId(u.id)}>查看</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">暂无用户</div>}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
      {viewId != null && <UserDetail userId={viewId} onClose={() => setViewId(null)} />}
    </div>
  );
};

export default Users;