import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { adminApi } from '../api';
import { money, pickupWhen, statusName } from '../utils/format';
import StatusTag from '../components/StatusTag';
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
  const { flash, node: toast } = useToast();
  const [gone, setGone] = useState(false); // 订单不存在/被删：给提示而非永久 loading
  const load = () => adminApi.getOrder(Number(id)).then((d) => { setOrder(d); setGone(false); }).catch(() => setGone(true));
  useEffect(() => { load(); }, [id]);

  const changeStatus = async (status: number) => {
    if (busy) return;
    // 标记完成不可逆（无撤销入口），只弹一道确认；文案用中文状态名，别把数据库状态码甩给店主
    const label = statusName(status);
    if (!confirm(`确认把这单标记为「${label}」？${status === 8 ? '完成后不可撤销。' : ''}`)) return;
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

  // 后台取消待付款单（含挂单）；组合子单会自动整组取消
  const cancelOrder = async () => {
    if (busy) return;
    const isGroupSub = !!order.groupId;
    if (!confirm(isGroupSub ? '这是组合单的子单，取消会整张组合单一起取消（库存/免费杯释放）。确认吗？' : '确认取消这张待付款单？取消后库存/免费杯会释放。')) return;
    setBusy(true);
    try {
      await adminApi.cancelOrder(Number(id), note.trim() || undefined);
      flash('已取消');
      setNote('');
      load();
    } catch (e: any) {
      flash(e?.message || '取消失败，请重试');
      load();
    } finally {
      setBusy(false);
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

  if (gone) return <div className="page-loading">订单不存在或已删除。<button className="btn btn-sm ml-2" onClick={() => nav('/orders')}>返回列表</button></div>;
  if (!order) return <div className="page-loading">加载中…</div>;

  // 收银台挂单（先打印后收款）：待付款且带挂单标记，可「确认收款」（须在订单加载完成后判，勿上移到守卫前）
  const canCollect = order.status === 1 && !!order._cashHold;
  const canCancel = order.status === 1;
  const canFinish = order.status=== 2;
  const nextStatus = canFinish ? [{ label: '标记完成', value: 8 }] : [];
  const paidAmount = order.paidAmount || 0;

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
          <div className="desc-item"><span>状态</span><StatusTag status={order.status} /></div>
          <div className="desc-item"><span>取货时间</span><b>{pickupWhen(order)}</b></div>
          <div className="desc-item"><span>消费方式</span><b>{order._serveText || (order.deliveryType === 2 ? '外卖' : order.serveType === 1 ? '堂食' : '打包')}{order.tableNo ? ` · ${order.tableNo} 号桌` : ''}{order.deliveryType === 2 && <span className="tag tag-warning ml-2">上门配送</span>}</b></div>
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
      {canCancel && (
        <div className="card card-flush">
          <div className="card-head"><h3>{order.groupId ? '取消整张组合单' : '取消订单'}</h3></div>
          <div className="p-5">
            <button className="btn btn-ghost" onClick={cancelOrder} disabled={busy}>确认取消</button>
          </div>
        </div>
      )}
      {canCollect && (
        <div className="card card-flush">
          <div className="card-head"><h3>收银台挂单 · 待收款</h3></div>
          <div className="p-5">
            <button className="btn" onClick={confirmCollect} disabled={busy}>确认收款 {money(order.finalAmount)}</button>
          </div>
        </div>
      )}
      {nextStatus.length > 0 && (
        <div className="card card-flush">
          <div className="card-head"><h3>修改状态</h3></div>
          <div className="p-5">
          <div className="form-row"><label>备注</label><input value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="row">
            {nextStatus.map((s) => (
              <button key={s.value} className="btn" onClick={() => changeStatus(s.value)}>{s.label}</button>
            ))}
          </div>
          </div>
        </div>
      )}
      {toast}
    </div>
  );
};

export default OrderDetail;
