import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { adminApi } from '../api';
import { money, pickupWhen } from '../utils/format';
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

  const voidCash = async () => {
    if (!confirm('撤销这张到店现金单？会退回库存，订单标记为已取消。此操作不可恢复。')) return;
    try {
      await adminApi.voidCashOrder(Number(id));
      flash('已撤销现金单');
      load();
    } catch (e: any) {
      flash(e?.message || '撤销失败');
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

  if (!order) return <div className="page-loading">加载中…</div>;

  const canFinish = order.status === 2;
  const nextStatus = canFinish ? [{ label: '标记完成', value: 8 }] : [];
  // 现金单（payMethod=9）且已付款未完成（后端 voidCashOrder 只认 status===2，前端口径与其对齐）
  const canVoidCash = order.payMethod === 9 && order.status === 2;
  // 余额单（payMethod=2）且已付款未完成（status=2）才可撤销
  const canVoidBalance = order.payMethod === 2 && order.status === 2;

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
          <div className="desc-item"><span>消费方式</span><b>{order._serveText || (order.deliveryType === 2 ? '外卖' : order.serveType === 1 ? '堂食' : '打包')}{order.deliveryType === 2 && <span className="tag tag-warning ml-2">上门配送</span>}</b></div>
          {order.deliveryType === 2
            ? null
            : <div className="desc-item"><span>取餐码</span><b>{order.pickupCode || '待生成'}</b></div>}
          <div className="desc-item"><span>金额</span><b>{money(order.finalAmount)}</b></div>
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
      {canVoidCash && (
        <div className="card card-flush">
          <div className="card-head"><h3>到店现金单</h3></div>
          <div className="p-5">
            <p className="text-3 mb-3">顾客未取/反悔时撤销此单：退回库存并标记为已取消。</p>
            <button className="btn btn-danger" onClick={voidCash}>撤销现金单</button>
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
      {toast}
    </div>
  );
};

export default OrderDetail;
