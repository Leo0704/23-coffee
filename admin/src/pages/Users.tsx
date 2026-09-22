import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminApi } from '../api';
import { money } from '../utils/format';
import { createIntentKey } from '../utils/idempotency';
import Modal from '../components/Modal';
import Pager from '../components/Pager';
import Select from '../components/Select';
import StatusTag from '../components/StatusTag';
import { useToast } from '../components/Toast';
import { TYPE_NAMES as couponTypeNames } from './Coupons';

const PAGE_SIZE = 20;

const pointTypeName = (t: number) => ['', '注册赠送', '消费获得', '兑换咖啡', '退款扣回', '过期清零', '抽奖消耗', '抽奖中奖'][t] || t;
const balanceTypeName = (t: number) => ['', '后台充值', '余额支付', '退款返还', '后台扣减'][t] || t;
// 与优惠券管理页共用同一套券类型文案（type=3 兑换码已废弃，不再单独映射）
const couponTypeName = (t: number) => couponTypeNames[t] || t;
const couponStatusName = (s: number) => ['', '未使用', '已使用', '已过期', '已作废'][s] || s;

const fmtDate = (v: any, withTime = false) => (v ? String(v).slice(0, withTime ? 16 : 10) : '—');

const UserDetail = ({ userId, onClose }: { userId: number; onClose: () => void }) => {
  const [tab, setTab] = useState('overview');
  const { flash, node: toast } = useToast();
  const [detail, setDetail] = useState<any>(null);
  const [points, setPoints] = useState<any>({ list: [], total: 0 });
  const [pointsPage, setPointsPage] = useState(1);
  const [coupons, setCoupons] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [issueTpl, setIssueTpl] = useState('');
  const [orders, setOrders] = useState<any>({ list: [], total: 0 });
  const [ordersPage, setOrdersPage] = useState(1);
  const [balLogs, setBalLogs] = useState<any>({ list: [], total: 0 });
  const [balPage, setBalPage] = useState(1);
  const [rcOpen, setRcOpen] = useState(false);
  const [rcAmount, setRcAmount] = useState('');
  const [rcNote, setRcNote] = useState('');
  const [rcBusy, setRcBusy] = useState(false);
  const rcIdem = useRef(createIntentKey()); // 充值幂等键：失败保留、成功才 commit
  const [ajOpen, setAjOpen] = useState(false);
  const [ajAmount, setAjAmount] = useState('');
  const [ajNote, setAjNote] = useState('');
  const [ajBusy, setAjBusy] = useState(false);
  const ajIdem = useRef(createIntentKey()); // 扣减幂等键：同上

  const load = () => {
    adminApi.getUser(userId).then(setDetail).catch(() => {});
    adminApi.getUserPoints(userId, { page: 1, pageSize: PAGE_SIZE }).then(setPoints).catch(() => {});
    adminApi.getUserCoupons(userId).then((d: any) => setCoupons(d || [])).catch(() => {});
    adminApi.listCoupons().then((d: any) => setTemplates((d || []).filter((c: any) => c.isActive))).catch(() => {});
    adminApi.getUserOrders(userId, { page: 1, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
    adminApi.getUserBalanceLogs(userId, { page: 1, pageSize: PAGE_SIZE }).then(setBalLogs).catch(() => {});
  };
  useEffect(() => { load(); }, [userId]);
  useEffect(() => {
    if (tab === 'points') adminApi.getUserPoints(userId, { page: pointsPage, pageSize: PAGE_SIZE }).then(setPoints).catch(() => {});
    if (tab === 'orders') adminApi.getUserOrders(userId, { page: ordersPage, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
    if (tab === 'balance') adminApi.getUserBalanceLogs(userId, { page: balPage, pageSize: PAGE_SIZE }).then(setBalLogs).catch(() => {});
  }, [tab, pointsPage, ordersPage, balPage]);

  const u = detail || {};
  return (
    <Modal open title={`用户详情 · ${u.nickname || `用户 ${userId}`}`} onClose={onClose} width={860}>
          <div className="row mb-4">
            {['overview', 'balance', 'points', 'coupons', 'orders'].map((t) => (
              <button key={t} className={`btn btn-sm ${tab === t ? '' : 'btn-ghost'}`} onClick={() => { setTab(t); setPointsPage(1); setOrdersPage(1); setBalPage(1); }}>
                {{ overview: '概览', balance: '余额', points: '积分明细', coupons: '优惠券', orders: '订单' }[t]}
              </button>
            ))}
          </div>

          {tab === 'overview' && (
            <div className="desc-grid">
              <div className="desc-item"><span>用户 ID</span><b>{u.id}</b></div>
              <div className="desc-item"><span>昵称</span><b>{u.nickname || '未设置'}</b></div>
              <div className="desc-item"><span>手机号</span><b>{u.phone || '未绑定'}</b></div>
              <div className="desc-item"><span>角色</span><b>{u.role === 2 ? '管理员' : '顾客'}</b></div>
              <div className="desc-item"><span>积分余额</span><b className="text-brand-main">{u.points ?? '—'} 分</b></div>
              <div className="desc-item"><span>账户余额</span><b className="text-brand-main">{money(u.balance)}</b></div>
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

          {tab === 'balance' && (
            <>
              <div className="row mb-3 gap-3">
                <span className="text-3">当前余额</span>
                <b className="text-brand-main text-lg">{money(u.balance)}</b>
                <button className="btn btn-sm" onClick={() => { setRcOpen((v) => !v); setAjOpen(false); }}>充值</button>
                <button className="btn btn-sm btn-ghost" onClick={() => { setAjOpen((v) => !v); setRcOpen(false); }}>扣减</button>
              </div>
              {rcOpen && (
                <div className="card mb-3 p-3">
                  <div className="row mb-2">
                    <input className="input w-48" type="number" min="0" step="0.01" placeholder="充值金额（元）" value={rcAmount} onChange={(e) => setRcAmount(e.target.value)} />
                    <input className="input flex-1" placeholder="备注（选填，如：微信转账充值）" value={rcNote} onChange={(e) => setRcNote(e.target.value)} />
                  </div>
                  <div className="row">
                    <button className="btn btn-sm" disabled={rcBusy} onClick={async () => {
                      const yuan = Number(rcAmount);
                      const amount = Math.round(yuan * 100);
                      if (!Number.isFinite(yuan) || amount <= 0) { flash('请输入正确的金额'); return; }
                      if (!confirm(`确认给会员充值 ¥${yuan}（${money(amount)}）？充值即时入账且无撤销路径，请核对金额与会员。`)) return;
                      setRcBusy(true);
                      // 幂等键：同一次「充值意图」的重试必须复用同一把 key（失败保留、成功才 commit），
                      // 否则响应丢失后店主再点一次会重复入账 —— 而充值是没有撤销路径的。
                      try {
                        await adminApi.rechargeBalance(userId, amount, rcNote.trim() || undefined, rcIdem.current.get());
                        rcIdem.current.commit();
                        flash(`已充值 ${money(amount)}`);
                        setRcAmount(''); setRcNote(''); setRcOpen(false); setBalPage(1);
                        adminApi.getUser(userId).then(setDetail).catch(() => {});
                        adminApi.getUserBalanceLogs(userId, { page: 1, pageSize: PAGE_SIZE }).then(setBalLogs).catch(() => {});
                      } catch (e: any) {
                        flash(e?.message || '充值失败');
                      } finally {
                        setRcBusy(false);
                      }
                    }}>{rcBusy ? '充值中…' : '确认充值'}</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => { setRcOpen(false); }}>取消</button>
                  </div>
                </div>
              )}
              {ajOpen && (
                <div className="card mb-3 p-3">
                  <div className="row mb-2">
                    <input className="input w-48" type="number" min="0" step="0.01" placeholder="扣减金额（元）" value={ajAmount} onChange={(e) => setAjAmount(e.target.value)} />
                    <input className="input flex-1" placeholder="原因（必填，如：充值录错扣回 / 线下提现）" value={ajNote} onChange={(e) => setAjNote(e.target.value)} />
                  </div>
                  <div className="row">
                    <button className="btn btn-sm" disabled={ajBusy} onClick={async () => {
                      const yuan = Number(ajAmount);
                      const abs = Math.round(yuan * 100);
                      if (!Number.isFinite(yuan) || abs <= 0) { flash('请输入大于 0 的金额'); return; }
                      if (!ajNote.trim()) { flash('请填写扣减原因'); return; }
                      if (!confirm(`确认从该会员余额扣减 ¥${yuan}？原因：${ajNote.trim()}（会写入流水留痕）`)) return;
                      setAjBusy(true);
                      // 同上：扣减也必须幂等（并发/重试会把余额扣两次）
                      try {
                        await adminApi.adjustBalance(userId, -abs, ajNote.trim(), ajIdem.current.get());
                        ajIdem.current.commit();
                        flash(`已扣减 ${money(abs)}`);
                        setAjAmount(''); setAjNote(''); setAjOpen(false); setBalPage(1);
                        adminApi.getUser(userId).then(setDetail).catch(() => {});
                        adminApi.getUserBalanceLogs(userId, { page: 1, pageSize: PAGE_SIZE }).then(setBalLogs).catch(() => {});
                      } catch (e: any) {
                        flash(e?.message || '扣减失败');
                      } finally {
                        setAjBusy(false);
                      }
                    }}>{ajBusy ? '提交中…' : '确认扣减'}</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => { setAjOpen(false); }}>取消</button>
                  </div>
                </div>
              )}
              <table>
                <thead><tr><th>时间</th><th>类型</th><th>金额</th><th>说明</th></tr></thead>
                <tbody>
                  {(balLogs.list || []).map((b: any) => (
                    <tr key={b.id}>
                      <td className="whitespace-nowrap">{fmtDate(b.createdAt, true)}</td>
                      <td>{balanceTypeName(b.type)}</td>
                      <td className={b.amount > 0 ? 'text-brand-success' : 'text-brand-error'}>
                        {b.amount > 0 ? '+' : ''}{money(b.amount)}
                      </td>
                      <td className="text-3">{b.remark || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {(balLogs.list || []).length === 0 && <div className="empty-state">暂无余额流水</div>}
              {balLogs.total > PAGE_SIZE && <Pager page={balPage} total={balLogs.total} hasMore={balPage * PAGE_SIZE < balLogs.total} onChange={setBalPage} />}
            </>
          )}

          {tab === 'points' && (
            <table>
              <thead><tr><th>时间</th><th>类型</th><th>积分</th><th>说明</th></tr></thead>
              <tbody>
                {(points.list || []).map((p: any) => (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap">{fmtDate(p.createdAt, true)}</td>
                    <td>{pointTypeName(p.type)}</td>
                    <td className={p.amount > 0 ? 'text-brand-success' : 'text-brand-error'}>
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
              <Select
                className="flex-1"
                value={issueTpl}
                onChange={setIssueTpl}
                placeholder="选择一张券补发…"
                options={templates.map((t: any) => ({ value: String(t.id), label: t.name }))}
                aria-label="补发优惠券"
              />
              <button className="btn btn-sm" onClick={async () => {
                if (!issueTpl) return;
                try {
                  const res: any = await adminApi.issueCoupon(Number(issueTpl), [userId]);
                  flash(res?.issued ? '已补发' : (res?.skipped?.[0]?.reason || '未发放'));
                  adminApi.getUserCoupons(userId).then((d: any) => setCoupons(d || [])).catch(() => {});
                } catch (e: any) {
                  flash(e?.message || '发放失败');
                }
              }}>补发一张</button>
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
                      <td><StatusTag status={o.status} refundSettled={o.refundSettled} /></td>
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
          {toast}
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
  // 手动新增会员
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
      flash('会员已建档');
      setCreateOpen(false); setCNick(''); setCPhone('');
      load();
    } catch (e: any) {
      flash(e?.message || '建档失败');
    } finally {
      setCreating(false);
    }
  };

  const [listErr, setListErr] = useState(false);
  const load = () => {
    adminApi.listUsers({ keyword: keyword || undefined, page, pageSize: PAGE_SIZE }).then((d: any) => {
      setList(d?.list || []);
      setTotal(d?.total || 0);
      setListErr(false);
    }).catch((e: any) => {
      // 失败不能渲染成「暂无用户」：店主会以为会员丢了
      if (e?.code === undefined) setListErr(true);
      setList([]);
    });
  };
  useEffect(() => { load(); }, [keyword, page]);

  const search = () => { setKeyword(kwInput.trim()); setPage(1); };

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <h2>用户与会员</h2>
          <p className="page-desc">查看积分/生日/券与订单；到店顾客想办会员，点右上角「新增会员」直接建档。</p>
        </div>
        <button className="btn" onClick={() => setCreateOpen(true)}>+ 新增会员</button>
      </div>
      <div className="card table-card">
        <div className="card-head">
          <span className="text-3">共 {total} 位用户</span>
          <div className="row">
            <input className="input w-48" placeholder="搜昵称 / 手机号 / 邀请码" value={kwInput} onChange={(e) => setKwInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <button className="btn" onClick={search}>搜索</button>
          </div>
        </div>
        <table>
          <thead><tr><th>ID</th><th>用户</th><th>手机号</th><th>积分</th><th>余额</th><th>累计实付</th><th>生日</th><th>订单数</th><th>注册时间</th><th>操作</th></tr></thead>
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
                <td><b className="text-brand-main">{u.points ?? 0}</b></td>
                <td>{money(u.balance)}</td>
                <td>{money(u.paidAmountAccum)}</td>
                <td>{fmtDate(u.birthday)}</td>
                <td>{u._count?.orders ?? 0}</td>
                <td className="whitespace-nowrap">{fmtDate(u.createdAt)}</td>
                <td><button className="btn btn-sm" onClick={() => openUser(u.id)}>查看</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {listErr ? (
          <div className="empty-state">
            加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => load()}>重试</button>
          </div>
        ) : (
          list.length === 0 && <div className="empty-state">暂无用户</div>
        )}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>
      {viewId != null && <UserDetail userId={viewId} onClose={closeUser} />}
      {toast}
      <Modal
        open={createOpen}
        title="新增会员"
        onClose={() => setCreateOpen(false)}
        width={380}
        footer={<>
          <button className="btn btn-ghost btn-sm" onClick={() => setCreateOpen(false)} disabled={creating}>取消</button>
          <button className="btn btn-sm" onClick={doCreate} disabled={creating}>{creating ? '建档中…' : '确认建档'}</button>
        </>}
      >
        <div>
          <div className="form-row"><label>昵称 *</label><input value={cNick} onChange={(e) => setCNick(e.target.value)} placeholder="顾客怎么称呼" /></div>
          <div className="form-row"><label>手机号 *</label><input value={cPhone} onChange={(e) => setCPhone(e.target.value)} placeholder="11 位手机号（会员主身份，必填）" /></div>
          <p className="text-3 mt-0">建档必须留手机号：积分/余额跟着手机号走、收银台可按尾号找到他；日后他微信登录绑同号会自动认回（不重复建档）。建档自动送注册礼。若该手机号已是会员会提示，请直接搜索选择。</p>
        </div>
      </Modal>
    </div>
  );
};

export default Users;