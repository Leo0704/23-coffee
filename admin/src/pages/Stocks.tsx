import { Fragment, useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { adminApi } from '../api';
import { localDate } from '../utils/format';
import { useToast } from '../components/Toast';

const REASON_NAMES: Record<string, string> = {
  'order-deduct': '下单扣减',
  'cancel-restore': '取消回补',
  'timeout-restore': '超时回补',
  manual: '手动调整',
  'sold-out': '设为售罄',
  restock: '补货上架',
  'daily-reset': '开门补定额',
};

// 现做：不记件数。其余：填数字，卖完即售罄。
const Stocks = () => {
  const [list, setList] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [activeCat, setActiveCat] = useState<number | null>(null);
  const [activeSub, setActiveSub] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ id: number; kind: 'stock' | 'quota' } | null>(null);
  const [editVal, setEditVal] = useState('');
  const [logs, setLogs] = useState<any[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [kw, setKw] = useState('');
  const { flash, node: toast } = useToast();

  const load = () => {
    adminApi
      .stockOverview()
      .then((d: any) => {
        setList(d || []);
        setLoadErr(false);
      })
      .catch((e: any) => {
        // 失败不能渲染成「这个分类下还没有商品」：店主会以为商品丢了
        if (e?.code === undefined) setLoadErr(true);
      });
    adminApi.listCategories().then((d: any) => setCats(d || [])).catch(() => {});
    // 流水面板开着时随库存操作一起刷新，防「改了库存但流水不更新」的账实假象
    if (logsOpen) {
      adminApi.stockLogs({ page: 1, pageSize: 20 }).then((d: any) => setLogs(d?.list || [])).catch(() => {});
    }
  };
  useEffect(() => { load(); }, []);

  const showLogs = async () => {
    if (logsOpen) { setLogsOpen(false); return; }
    const d: any = await adminApi.stockLogs({ page: 1, pageSize: 20 }).catch(() => null);
    setLogs(d?.list || []);
    setLogsOpen(true);
  };

  // 整组切换 = 把组内每个商品的销售方式逐个改（商品级字段）；分类 madeNow 只是新建模板，不再经分类中转
  const setType = async (p: any, instant: boolean) => {
    if (p.stockType === 'instant' === instant) return;
    if (!p.categoryId) { flash('先把商品挂到小分类，再设现做/记库存'); return; }
    const same = list.filter((x) => x.categoryId === p.categoryId);
    if (same.length > 1 && !confirm(`「${p.categoryName}」下 ${same.length} 个商品都会变成${instant ? '现做（不记件数）' : '记库存'}。继续？`)) return;
    try {
      await Promise.all(same.map((x) => adminApi.updateProduct(x.id, { stockMode: instant ? 1 : 2 })));
      flash(instant ? '已设为现做' : '已改为记库存');
      load();
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };

  const save = async () => {
    if (!editing) return;
    const v = Number(editVal);
    if (!Number.isInteger(v) || v < 0) { flash('需为非负整数'); return; }
    try {
      if (editing.kind === 'quota') await adminApi.setQuota(editing.id, v);
      else await adminApi.setStock(editing.id, v);
      setEditing(null);
      flash('已保存');
      load();
    } catch (e: any) { flash(e?.message || '保存失败'); }
  };

  const tabCls = (on: boolean) => 'btn btn-sm ' + (on ? '' : 'btn-ghost');
  const curCat = activeCat == null ? null : cats.find((c: any) => c.id === activeCat);

  const visible = kw.trim()
    ? list.filter((p) => String(p.name || '').toLowerCase().includes(kw.trim().toLowerCase()))
    : list;
  const groups: { parent: string; sub: string; items: any[] }[] = [];
  for (const parent of cats) {
    if (activeCat != null && parent.id !== activeCat) continue;
    for (const sub of (parent.children || [])) {
      if (activeSub != null && sub.id !== activeSub) continue;
      const items = visible.filter((p) => p.categoryId === sub.id);
      if (items.length) groups.push({ parent: parent.name, sub: Number(sub.isActive) === 0 ? `${sub.name}（停用）` : sub.name, items });
    }
  }
  const uncat = (activeCat == null && activeSub == null) ? visible.filter((p) => !p.categoryId) : [];

  const renderRow = (p: any) => (
    <tr key={p.id}>
      <td>{p.name}</td>
      <td>
        {/* 现做/记库存挂在“小分类”上，不是单个商品：这里只显示结果，切换按钮放到组头 */}
        {!p.categoryId ? (
          <span className="text-3">—</span>
        ) : p.stockType === 'instant' ? (
          <span className="tag tag-warning" title="整组设置见上方分类行">现做</span>
        ) : (
          <span className="tag tag-gray" title="整组设置见上方分类行">记库存</span>
        )}
      </td>
      <td>
        {p.stockType === 'instant'
          ? <span className="text-3">—</span>
          : editing?.id === p.id && editing.kind === 'quota' ? (
            <div className="row">
              <input className="input w-20" type="number" autoFocus value={editVal} onChange={(e) => setEditVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
              <button className="btn btn-sm" onClick={save}>保存</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setEditing(null)}>取消</button>
            </div>
          ) : (
            <span>{p.dailyQuota ?? 0}</span>
          )}
      </td>
      <td>
        {p.stockType === 'instant'
          ? <span className="text-3">不限</span>
          : editing?.id === p.id && editing.kind === 'stock' ? (
            <div className="row">
              <input className="input w-20" type="number" autoFocus value={editVal} onChange={(e) => setEditVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
              <button className="btn btn-sm" onClick={save}>保存</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setEditing(null)}>取消</button>
            </div>
          ) : (
            <b className={p.stock === 0 ? 'text-brand-error' : ''}>{p.stock === 0 ? '售罄' : (p.stock ?? 0)}</b>
          )}
      </td>
      <td>
        {p.stockType !== 'instant' && !(editing?.id === p.id) && (
          <div className="row">
            <button className="btn btn-sm btn-ghost" onClick={() => { setEditing({ id: p.id, kind: 'quota' }); setEditVal(String(p.dailyQuota ?? 0)); }}>改定额</button>
            <button className="btn btn-sm btn-ghost" onClick={() => { setEditing({ id: p.id, kind: 'stock' }); setEditVal(String(p.stock ?? 0)); }}>改库存</button>
            <button className={`btn btn-sm ${p.stock === 0 ? 'btn-ghost' : 'btn-danger'}`}
              onClick={async () => {
                // 售罄/重新上架一键直改：加确认防误触
                if (p.stock !== 0 && !confirm(`确认把「${p.name}」设为今日售罄（库存 0）？`)) return;
                // 重新上架补回当日定额；没设定额（0）才退回 1，避免「上架后只能卖一杯」
                const target = p.stock === 0 ? Math.max(1, Number(p.dailyQuota) || 0) : 0;
                try {
                  await adminApi.setStock(p.id, target, p.stock === 0 ? '重新上架' : '售罄');
                  load();
                } catch (e: any) { flash(e?.message || '操作失败'); }
              }}>
              {p.stock === 0 ? '重新上架' : '今日售罄'}
            </button>
          </div>
        )}
      </td>
    </tr>
  );

  return (
    <div>
      <div className="page-title">
        <h2>库存管理</h2>
        <button className="btn btn-ghost" onClick={showLogs}>
          <History size={14} /> {logsOpen ? '收起流水' : '出入库流水'}
        </button>
      </div>

      {logsOpen && (
        <div className="card table-card">
          <div className="card-head"><h3>库存流水（最近 20 条）</h3></div>
          <table>
            <thead><tr><th>时间</th><th>商品</th><th>变动</th><th>变后余量</th><th>原因</th></tr></thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="whitespace-nowrap">{localDate(l.createdAt, true)}</td>
                  <td>{l.product?.name}</td>
                  <td className={l.changeAmount > 0 ? 'text-brand-success' : 'text-brand-error'}>
                    {l.changeAmount > 0 ? `+${l.changeAmount}` : l.changeAmount}
                  </td>
                  <td>{l.afterAmount}</td>
                  <td>{REASON_NAMES[l.reason] || l.reason}{l.note ? ` · ${l.note}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {logs.length === 0 && <div className="empty-state">还没有流水记录</div>}
        </div>
      )}

      <div className="filter-tabs">
        <button className={tabCls(activeCat == null)} onClick={() => { setActiveCat(null); setActiveSub(null); }}>全部</button>
        {cats.map((c: any) => (
          <button key={c.id} className={tabCls(activeCat === c.id)} onClick={() => { setActiveCat(c.id); setActiveSub(null); }}>
            {c.name}
          </button>
        ))}
      </div>

      {curCat && (
        <div className="filter-tabs is-sub">
          <button className={'btn btn-sm btn-ghost ' + (activeSub == null ? '!bg-brand-main-light !text-brand-main' : '')} onClick={() => setActiveSub(null)}>全部</button>
          {(curCat.children || []).map((c: any) => (
            <button
              key={c.id}
              className={'btn btn-sm btn-ghost ' + (activeSub === c.id ? '!bg-brand-main-light !text-brand-main' : '')}
              onClick={() => setActiveSub(c.id)}
            >
              {c.name}{Number(c.isActive) === 0 ? '（停用）' : ''}
            </button>
          ))}
        </div>
      )}

      <div className="card table-card">
        <div className="card-head">
          <h3>商品库存</h3>
          <input
            className="input"
            style={{ width: 220 }}
            placeholder="搜商品名…"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
        </div>
        <table>
          <thead><tr><th>商品</th><th>类型</th><th>定额</th><th>当前库存</th><th>操作</th></tr></thead>
          <tbody>
            {groups.map((g) => {
              const allInstant = g.items.every((p) => p.stockType === 'instant');
              return (
                <Fragment key={`${g.parent}-${g.sub}`}>
                  <tr>
                    <td colSpan={5} className="!bg-cream-50">
                      <div className="row justify-between items-center gap-2 flex-wrap">
                        <span className="text-3 text-xs font-medium">
                          {g.parent} / {g.sub} · {g.items.length} 个商品
                        </span>
                        <span className="row gap-1">
                          <button
                            type="button"
                            className={'btn btn-sm' + (allInstant ? '' : ' btn-ghost')}
                            onClick={() => setType(g.items[0], true)}
                          >
                            整组现做
                          </button>
                          <button
                            type="button"
                            className={'btn btn-sm' + (allInstant ? ' btn-ghost' : '')}
                            onClick={() => setType(g.items[0], false)}
                          >
                            整组记库存
                          </button>
                        </span>
                      </div>
                    </td>
                  </tr>
                  {g.items.map(renderRow)}
                </Fragment>
              );
            })}
            {uncat.length > 0 && (
              <Fragment key="uncat">
                <tr>
                  <td colSpan={5} className="!bg-cream-50 text-3 text-xs font-medium">未分类</td>
                </tr>
                {uncat.map(renderRow)}
              </Fragment>
            )}
          </tbody>
        </table>
        {loadErr ? (
          <div className="empty-state">
            加载失败：网络或服务异常，<button className="btn btn-sm btn-ghost" onClick={() => load()}>重试</button>
          </div>
        ) : (
          groups.length === 0 && uncat.length === 0 && <div className="empty-state">{kw.trim() ? '没有匹配的商品，换个关键词试试' : '这个分类下还没有商品'}</div>
        )}
        {toast}
      </div>
    </div>
  );
};

export default Stocks;
