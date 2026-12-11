import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminApi } from '../api';
import { localDate, money } from '../utils/format';
import { createIntentKey } from '../utils/idempotency';
import Modal from '../components/Modal';
import Pager from '../components/Pager';
import Select from '../components/Select';
import StatusTag from '../components/StatusTag';
import { useToast } from '../components/Toast';

const PAGE_SIZE = 20;

const pointTypeName = (t: number) => ['', '注册赠送', '消费获得', '兑换咖啡', '旧退款扣回', '过期清零', '抽奖消耗', '抽奖中奖'][t] || t;
const balanceTypeName = (t: number) => ['', '后台充值', '余额支付', '旧退款返还', '后台扣减'][t] || t;

// 接口时间是 UTC，必须按本地时区转；直接截 ISO 串会让北京时间慢 8 小时
const fmtDate = (v: any, withTime = false) => localDate(v, withTime);

const UserDetail = ({ userId, onClose }: { userId: number; onClose: () => void }) => {
  const [tab, setTab] = useState('overview');
  const { flash, node: toast } = useToast();
  const [detail, setDetail] = useState<any>(null);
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
  const [grantBusy, setGrantBusy] = useState(false);
  const grantIdem = useRef(createIntentKey()); // 补发免费杯幂等键：双击/重发只发一张

  const load = () => {
    adminApi.getUser(userId).then(setDetail).catch(() => {});
    adminApi.getUserOrders(userId, { page: 1, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
    adminApi.getUserBalanceLogs(userId, { page: 1, pageSize: PAGE_SIZE }).then(setBalLogs).catch(() => {});
  };
  useEffect(() => { load(); }, [userId]);
  useEffect(() => {
    if (tab === 'orders') adminApi.getUserOrders(userId, { page: ordersPage, pageSize: PAGE_SIZE }).then(setOrders).catch(() => {});
    if (tab === 'balance') adminApi.getUserBalanceLogs(userId, { page: balPage, pageSize: PAGE_SIZE }).then(setBalLogs).catch(() => {});
  }, [tab, ordersPage, balPage]);

  const u = detail || {};
  return (
    <Modal open title={`用户详情 · ${u.nickname || `用户 ${userId}`}`} onClose={onClose} width={860}>
          <div className="row mb-4">
            {['overview', 'balance', 'orders'].map((t) => (
              <button key={t} className={`btn btn-sm ${tab === t ? '' : 'btn-ghost'}`} onClick={() => { setTab(t); setOrdersPage(1); setBalPage(1); }}>
                {{ overview: '概览', balance: '余额', orders: '订单' }[t]}
              </button>
            ))}
          </div>

          {tab === 'overview' && (
            <div className="desc-grid">
              <div className="desc-item"><span>用户 ID</span><b>{u.id}</b></div>
              <div className="desc-item"><span>昵称</span><b>{u.nickname || '未设置'}</b></div>
              <div className="desc-item"><span>手机号</span><b>{u.phone || '未绑定'}</b></div>
              <div className="desc-item"><span>角色</span><b>{u.role === 2 ? '管理员' : '顾客'}</b></div>
              <div className="desc-item"><span>账户余额</span><b className="text-brand-main">{money(u.balance)}</b></div>
              <div className="desc-item"><span>累计实付</span><b>{money(u.paidAmountTotal)}</b></div>
              <div className="desc-item"><span>会员</span><b>{u.memberLevel === 1 ? '是（永久）' : '否'}</b></div>
              <div className="desc-item"><span>免费杯</span><b>{u.freeCups ?? 0} 张</b></div>
              <div className="desc-item"><span>抽奖券</span><b>{u.lotteryTickets ?? 0} 张</b></div>
              <div className="desc-item"><span>邀请码</span><b>{u.invitationCode}</b></div>
              <div className="desc-item"><span>邀请人</span><b>{u.inviter ? `${u.inviter.nickname || '用户'}（ID ${u.inviter.id}）` : '无'}</b></div>
              <div className="desc-item"><span>注册时间</span><b>{fmtDate(u.createdAt, true)}</b></div>
              <div className="desc-item"><span>最近登录</span><b>{fmtDate(u.lastLoginAt, true)}</b></div>
              <div className="desc-item"><span>订单数</span><b>{u.orderCount ?? 0}</b></div>
              <div className="desc-item"><span>补发</span><button className="btn btn-sm" disabled={grantBusy} onClick={async () => {
                if (grantBusy) return;
                if (!confirm('给该会员补发 1 张免费杯？（一单只能用一张，永久有效）')) return;
                setGrantBusy(true);
                try { await adminApi.grantFreeCup(userId, '后台补发', grantIdem.current.get()); grantIdem.current.commit(); flash('已补发 1 张免费杯'); load(); }
                catch (e: any) { flash(e?.message || '补发失败'); }
                finally { setGrantBusy(false); }
              }}>{grantBusy ? '补发中…' : '补发免费杯'}</button></div>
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
      setListErr(true); // 含后端 500（带错误码）：显示错误态+重试，不能落「暂无用户」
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
        </div>
        <button className="btn" onClick={() => setCreateOpen(true)}>+ 新增会员</button>
      </div>
      <div className="card table-card">
        <div className="card-head">
          <span className="text-3">共 {total} 位用户</span>
          <div className="row">
            <input className="input" style={{ width: 230 }} placeholder="昵称 / 手机号 / 邀请码" value={kwInput} onChange={(e) => setKwInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
            <button className="btn" onClick={search}>搜索</button>
          </div>
        </div>
        <table>
          <thead><tr><th>ID</th><th>用户</th><th>手机号</th><th>会员</th><th>余额</th><th>免费杯</th><th>订单数</th><th>注册时间</th><th>操作</th></tr></thead>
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
                <td>{u.memberLevel === 1 ? <span className="tag tag-success">会员</span> : '—'}</td>
                <td>{money(u.balance)}</td>
                <td>{u.freeCups ?? 0}</td>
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
        </div>
      </Modal>
    </div>
  );
};

export default Users;