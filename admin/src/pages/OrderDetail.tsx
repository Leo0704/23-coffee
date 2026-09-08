import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { adminApi } from '../api';
import { money, pickupWhen } from '../utils/format';
import StatusTag from '../components/StatusTag';
import Modal from '../components/Modal';
import { useToast } from '../components/Toast';

// 把下单时的定制留言拼成可读文案
const customText = (it: any): string => {
  const co = it?.customOptions;
  if (!co) return '';
  return co.message ? `备注：${co.message}` : '';
};

const OrderDetail = () => {
  const { id } = useParams();
  const nav = useNavigate();
  const [order, setOrder] = useState<any>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // 线下退款登记弹窗：refundTarget 区分单订单（order）与组合单整组（group）
  const [refundTarget, setRefundTarget] = useState<'order' | 'group' | null>(null);
  const [refundAmt, setRefundAmt] = useState('');
  const [refundNote, setRefundNote] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const { flash, node: toast } = useToast();
  const load = () => adminApi.getOrder(Number(id)).then(setOrder).catch(() => {});
  useEffect(() => { load(); }, [id]);

  const changeStatus = async (status: number) => {
    if (busy) return;
    setBusy(true);
    try {
      await adminApi.changeOrderStatus(Number(id), status, note);
      setNote('');
      load();
    } catch (e: any) {
      flash(e?.message || '操作失败，请重试');
      load();
    } finally {
      setBusy(false);
    }
  };

  // 打开登记弹窗：单订单默认填应收全额（实收）；组合单金额=整组实收，组内单张无法预知整组数，留空由后端校验提示
  const openRefund = (target: 'order' | 'group') => {
    setRefundTarget(target);
    setRefundNote('');
    setRefundAmt(target === 'order' ? (((order?.paidAmount || 0)) / 100).toFixed(2) : '');
  };

  const submitRefund = async () => {
    if (!refundTarget || !order) return;
    const yuan = Number(refundAmt);
    const amount = Math.round((Number.isFinite(yuan) ? yuan : 0) * 100);
    if (amount <= 0) { flash('请填写正确的实退金额'); return; }
    if (refundTarget === 'order') {
      const paid = order.paidAmount || 0;
      if (amount !== paid) { flash(`退款金额须等于本单应收全额 ¥${(paid / 100).toFixed(2)}（暂不支持部分退）`); return; }
    }
    setRefundBusy(true);
    try {
      await adminApi.registerManualRefund({
        refType: refundTarget,
        refId: refundTarget === 'group' ? Number(order.groupId) : Number(id),
        amount,
        note: refundNote.trim() || undefined,
      });
      flash(refundTarget === 'group' ? '已登记整组退款' : '已登记线下退款');
      setRefundTarget(null);
      load();
    } catch (e: any) {
      flash(e?.message || '登记失败，请重试');
    } finally {
      setRefundBusy(false);
    }
  };

  const voidBalance = async () => {
    if (!confirm('撤销这张余额支付单？会退回余额与库存、回滚已发积分，订单标记为已取消。此操作不可恢复。')) return;
    try {
      await adminApi.voidBalanceOrder(Number(id));
      flash('已撤销余额单，金额已退回用户余额');
      load();
    } catch (e: any) {
      flash(e?.message || '撤销失败');
    }
  };

  // 收银台挂单（先打印后收款）：待付款且带挂单标记，可「确认收款」
  const confirmCollect = async () => {
    if (busy) return;
    if (!confirm(`确认已收款 ${money(order.finalAmount)}？确认后订单置为已付款并出取餐码。`)) return;
    setBusy(true);
    try {
      await adminApi.confirmCashCollect(Number(id));
      flash('已确认收款');
      load();
    } catch (e: any) {
      flash(e?.message || '操作失败，请重试');
      load();
    } finally {
      setBusy(false);
    }
  };

  if (!order) return <div className="page-loading">加载中…</div>;

  // 收银台挂单（先打印后收款）：待付款且带挂单标记，可「确认收款」（须在订单加载完成后判，勿上移到守卫前）
  const canCollect = order.status === 1 && !!order._cashHold;
  const canFinish = order.status === 2;
  const nextStatus = canFinish ? [{ label: '标记完成', value: 8 }] : [];
  // 余额单（payMethod=2）且已付款未完成（status=2）才可撤销（系统内退回余额）
  const canVoidBalance = order.payMethod === 2 && order.status === 2;
  // 单订单已收款项（现金/微信等，paidAmount>0）可「线下退款登记」；余额单走上方系统内撤销，不在此登记
  const paidAmount = order.paidAmount || 0;
  const refundableSingle =
    !order.groupId && [2, 8, 10].includes(order.status) && paidAmount > 0
    && !(order.payMethod === 2 && (order.status === 2 || order.status === 10)); // 余额单内部已退，不需线下登记
  const canRefundOrder = refundableSingle && order.refundSettled !== 2;
  const refundDoneOrder = refundableSingle && order.refundSettled === 2;
  // 组合单子单（payMethod=1 微信整组支付）：子单有实收说明组已收款，可整组登记一次；组无 refundSettled，借子单标记判断是否已登记
  const refundableGroup = !!order.groupId && order.payMethod === 1 && [2, 8, 10].includes(order.status) && paidAmount > 0;
  const canRefundGroup = refundableGroup && order.refundSettled !== 2;
  const refundDoneGroup = refundableGroup && order.refundSettled === 2;

  return (
    <div>
      <div className="page-title">
        <div className="page-title-block">
          <button type="button" className="page-back" onClick={() => nav('/orders')}>
            <ChevronLeft size={14} /> 订单管理
          </button>
          <h2>订单详情</h2>
        </div>
      </div>
      <div className="card card-flush">
        <div className="card-head"><h3>基本信息</h3></div>
        <div className="p-5">
        <div className="desc-grid">
          <div className="desc-item"><span>订单号</span><b>{order.orderNo}{order.payMethod === 9 && <span className="tag tag-warning ml-2">到店现金</span>}{order.payMethod === 2 && <span className="tag tag-warning ml-2">余额支付</span>}</b></div>
          <div className="desc-item"><span>会员</span><b>{order._member?.staff ? '店内单（未绑会员）' : order._member?.id != null ? (
            <button type="button" className="page-back !mb-0" onClick={() => nav(`/users?id=${order._member.id}`)}>#{order._member.id}{order._member.name ? ` ${order._member.name}` : ''}{order._member.phone ? ` ${order._member.phone}` : ''} →</button>
          ) : '—'}</b></div>
          <div className="desc-item"><span>状态</span><StatusTag status={order.status} refundSettled={order.refundSettled} /></div>
          <div className="desc-item"><span>取货时间</span><b>{pickupWhen(order)}</b></div>
          <div className="desc-item"><span>消费方式</span><b>{order._serveText || (order.deliveryType === 2 ? '外卖' : order.serveType === 1 ? '堂食' : '打包')}{order.deliveryType === 2 && <span className="tag tag-warning ml-2">上门配送</span>}</b></div>
          {order.deliveryType === 2
            ? null
            : <div className="desc-item"><span>取餐码</span><b>{order.pickupCode || '待生成'}</b></div>}
          <div className="desc-item"><span>金额</span><b>{money(order.finalAmount)}</b></div>
          {paidAmount > 0 && <div className="desc-item"><span>实收</span><b>{money(paidAmount)}</b></div>}
          <div className="desc-item"><span>备注</span><b>{order.notes || '无'}</b></div>
        </div>
        </div>
      </div>
      <div className="card table-card">
        <div className="card-head"><h3>商品</h3></div>
        <table>
          <thead><tr><th>名称</th><th>规格</th><th>定制信息</th><th>数量</th><th>小计</th></tr></thead>
          <tbody>
            {(order.items || []).map((it: any) => (
              <tr key={it.id}>
                <td>{it.productSnapshot?.name}</td>
                <td>{it.specName || '-'}</td>
                <td>{customText(it) || '-'}</td>
                <td>{it.qty}</td>
                <td>{money(it.subtotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canCollect && (
        <div className="card card-flush">
          <div className="card-head"><h3>收银台挂单 · 待收款</h3></div>
          <div className="p-5">
            <p className="text-3 mb-3">本单由收银台挂单（先打印后收款），顾客结账后点下方按钮确认。确认后订单置为已付款并出取餐码。</p>
            <button className="btn" onClick={confirmCollect} disabled={busy}>确认收款 {money(order.finalAmount)}</button>
          </div>
        </div>
      )}
      {nextStatus.length > 0 && (
        <div className="card card-flush">
          <div className="card-head"><h3>修改状态</h3></div>
          <div className="p-5">
          <p className="text-3 mb-3">预约单请在这里点完成。现做单到打烊会自动完成，也可以提前点。</p>
          <div className="form-row"><label>备注</label><input value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="row">
            {nextStatus.map((s) => (
              <button key={s.value} className="btn" onClick={() => changeStatus(s.value)}>{s.label}</button>
            ))}
          </div>
          </div>
        </div>
      )}
      {(canRefundOrder || refundDoneOrder) && (
        <div className="card card-flush">
          <div className="card-head"><h3>线下退款登记</h3></div>
          <div className="p-5">
            {canRefundOrder ? (
              <>
                <p className="text-3 mb-3">把钱线下退给顾客后在此登记，用于对账核算（系统不做线上退款）。本单实收 ¥{(paidAmount / 100).toFixed(2)}，须按该全额登记；登记后待取货单会置为已取消、回补库存并回滚会员权益。</p>
                <button className="btn" onClick={() => openRefund('order')}>登记线下退款</button>
              </>
            ) : (
              <p className="text-3 mb-0">本单已登记线下退款 <b className="text-brand-main">{money(order.refundSettledAmount || paidAmount)}</b>，已计入「退款登记」台账，无需再操作。</p>
            )}
          </div>
        </div>
      )}
      {canVoidBalance && (
        <div className="card card-flush">
          <div className="card-head"><h3>余额支付单</h3></div>
          <div className="p-5">
            <p className="text-3 mb-3">顾客未取/反悔时撤销此单：退回余额与库存、回滚已发积分，并标记为已取消。</p>
            <button className="btn btn-danger" onClick={voidBalance}>撤销余额单并退款</button>
          </div>
        </div>
      )}
      {(canRefundGroup || refundDoneGroup) && (
        <div className="card card-flush">
          <div className="card-head"><h3>组合单退款登记</h3></div>
          <div className="p-5">
            {canRefundGroup ? (
              <>
                <p className="text-3 mb-3">该单属于组合单：顾客一次支付了本组多张跨天交付的子单。整组线下退款后请在此登记一次（金额 = 整组实收全额，暂不支持部分退，后端会校验）。</p>
                <button className="btn" onClick={() => openRefund('group')}>整组退款登记</button>
              </>
            ) : (
              <p className="text-3 mb-0">该组合单已登记整组退款（本子单 <b className="text-brand-main">{money(order.refundSettledAmount || paidAmount)}</b> 已随之入账），已计入「退款登记」台账，无需再操作。</p>
            )}
          </div>
        </div>
      )}
      <Modal open={!!refundTarget} title={refundTarget === 'group' ? '组合单整组退款登记' : '线下退款登记'}
        onClose={() => { if (!refundBusy) setRefundTarget(null); }} width={440}>
        <div className="form-row">
          <label>线下实退金额（元）*</label>
          <input type="number" inputMode="decimal" min="0" step="0.01" value={refundAmt}
            onChange={(e) => setRefundAmt(e.target.value)} placeholder="如：58.00" disabled={refundBusy} />
          {refundTarget === 'order'
            ? <p className="text-3 mt-1 mb-0">本单实收（应收全额）¥{(paidAmount / 100).toFixed(2)}：金额须等于该全额，提交时会校验。</p>
            : <p className="text-3 mt-1 mb-0">组合单金额须等于整组实收全额（可查微信收款记录或该组其他子单），后端会校验并提示正确金额。</p>}
        </div>
        <div className="form-row">
          <label>备注（选填）</label>
          <textarea rows={3} value={refundNote} onChange={(e) => setRefundNote(e.target.value)} placeholder="如：顾客到店退款" disabled={refundBusy} />
        </div>
        <p className="text-3 mb-0">登记仅用于对账核算，系统不做线上退款；待取货订单会一并置为已取消并回补库存、回滚会员权益。</p>
        <div className="row gap-2 mt-3">
          <button className="btn btn-ghost btn-sm" onClick={() => setRefundTarget(null)} disabled={refundBusy}>取消</button>
          <button className="btn btn-sm" onClick={submitRefund} disabled={refundBusy}>{refundBusy ? '登记中…' : '确认登记'}</button>
        </div>
      </Modal>
      {toast}
    </div>
  );
};

export default OrderDetail;
