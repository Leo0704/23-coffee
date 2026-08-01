import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { adminApi } from '../api';
import { money } from '../utils/format';
import StatusTag from '../components/StatusTag';

const refundStatusName = (s: number) => ['', '待处理', '商家已同意', '商家已拒绝', '已同意'][s] || s;

// 把下单时的定制信息（夹心口味/悄悄话留言）拼成可读文案
const customText = (it: any): string => {
  const co = it?.customOptions;
  if (!co) return '';
  const parts: string[] = [];
  const fillings = co.fillings;
  if (fillings) {
    if (fillings.layer1) parts.push(`第一层夹心：${fillings.layer1}`);
    if (fillings.layer2) parts.push(`第二层夹心：${fillings.layer2}`);
  }
  if (co.message) parts.push(`悄悄话：${co.message}`);
  return parts.join(' ｜ ');
};

const OrderDetail = () => {
  const { id } = useParams();
  const [order, setOrder] = useState<any>(null);
  const [note, setNote] = useState('');
  const [refundNote, setRefundNote] = useState('');
  const load = () => adminApi.getOrder(Number(id)).then(setOrder).catch(() => {});
  useEffect(() => { load(); }, [id]);

  const changeStatus = async (status: number) => {
    await adminApi.changeOrderStatus(Number(id), status, note);
    setNote('');
    load();
  };

  const addProgress = async (stage: number, content: string) => {
    await adminApi.addOrderProgress(Number(id), { stage, content });
    load();
  };

  const agreeRefund = async () => {
    if (!confirm('确认同意退款？同意后订单将变为已退款。')) return;
    await adminApi.agreeRefund(Number(id), refundNote || undefined);
    setRefundNote('');
    load();
  };

  const rejectRefund = async () => {
    if (!confirm('确认拒绝退款申请？')) return;
    await adminApi.rejectRefund(Number(id), refundNote || undefined);
    setRefundNote('');
    load();
  };

  if (!order) return <div>加载中…</div>;

  const nextStatus: Record<number, { label: string; value: number }[]> = {
    2: [{ label: '开始制作', value: 3 }],
    3: [{ label: '已出炉', value: 4 }],
    4: [{ label: '已自提', value: 7 }, { label: '配送中', value: 5 }],
    5: [{ label: '已送达', value: 6 }],
    6: [{ label: '已完成', value: 8 }],
    7: [{ label: '已完成', value: 8 }],
  };

  return (
    <div>
      <div className="page-title"><h2>订单详情</h2></div>
      <div className="card">
        <div className="desc-grid">
          <div className="desc-item"><span>订单号</span><b>{order.orderNo}</b></div>
          <div className="desc-item"><span>状态</span><StatusTag status={order.status} /></div>
          <div className="desc-item"><span>取货日期</span><b>{order.pickupDate?.slice(0, 10)}</b></div>
          <div className="desc-item"><span>取货码</span><b>{order.pickupCode || '待生成'}</b></div>
          <div className="desc-item"><span>金额</span><b>{money(order.finalAmount)}</b></div>
          <div className="desc-item"><span>备注</span><b>{order.notes || '无'}</b></div>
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
      {(order.refunds || []).length > 0 && (
        <div className="card mt-6">
          <h3>退款申请</h3>
          {(order.refunds || []).map((r: any) => (
            <div key={r.id} className="mt-3 pt-3 border-t border-brand-border">
              <p><b>原因：</b>{r.reason || '未填写'}</p>
              <p><b>金额：</b>{money(r.refundAmount)}</p>
              <p><b>状态：</b>{refundStatusName(r.status)}{r.bakerNote ? `（${r.bakerNote}）` : ''}</p>
              {r.status === 1 && (
                <>
                  <div className="form-row"><label>处理备注</label><input value={refundNote} onChange={(e) => setRefundNote(e.target.value)} /></div>
                  <div className="row">
                    <button className="btn" onClick={agreeRefund}>同意退款</button>
                    <button className="btn btn-ghost" onClick={rejectRefund}>拒绝</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {nextStatus[order.status]?.length > 0 && (
        <div className="card mt-6">
          <h3>修改状态</h3>
          <div className="form-row"><label>备注</label><input value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="row">
            {nextStatus[order.status].map((s) => (
              <button key={s.value} className="btn" onClick={() => changeStatus(s.value)}>{s.label}</button>
            ))}
          </div>
        </div>
      )}
      {[2, 3, 4].includes(order.status) && (
        <div className="card mt-6">
          <h3>添加进度</h3>
          <div className="row">
            {[
              { label: '准备中', value: 1 },
              { label: '打发', value: 2 },
              { label: '烘烤', value: 3 },
              { label: '装饰', value: 4 },
              { label: '完成', value: 5 },
            ].map((s) => (
              <button key={s.value} className="btn btn-sm" onClick={() => addProgress(s.value, s.label)}>{s.label}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default OrderDetail;
