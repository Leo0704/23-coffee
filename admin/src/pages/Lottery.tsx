import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { dtLabel, money } from '../utils/format';
import Modal from '../components/Modal';
import Select from '../components/Select';
import { useToast } from '../components/Toast';

const PRIZE_TYPES = [
  { value: 0, label: '固定红包（返余额）' },
  { value: 1, label: '本单免单（返余额）' },
  { value: 2, label: '随机红包（返余额）' },
  { value: 4, label: '神秘礼品（到店领实物）' },
];

const MAX_BOX_SLOTS = 1000;

const typeLabel = (t: number) => PRIZE_TYPES.find((p) => p.value === Number(t))?.label || '历史奖品';

const emptyPrize = {
  name: '',
  type: 0,
  amountYuan: '',
  minYuan: '',
  maxYuan: '',
  capYuan: '',
  giftDesc: '',
  boxCount: 1,
  sortOrder: 0,
};

const yuanToCents = (v: any) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
};
const centsToYuan = (v: any) => (v == null || v === '' ? '' : String(Number(v) / 100));

const Lottery = () => {
  const [cfg, setCfg] = useState<any>({ enabled: 0 });
  const [list, setList] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [editing, setEditing] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [gifts, setGifts] = useState<any[]>([]);
  const [giftFilter, setGiftFilter] = useState<'1' | '2' | ''>('1');
  const [giftBusy, setGiftBusy] = useState(0);
  const { flash, node: toast } = useToast();

  const load = async () => {
    try {
      const [c, p, s]: any = await Promise.all([
        adminApi.getLotteryConfig(),
        adminApi.listLotteryPrizes(),
        adminApi.getLotteryBudget(),
      ]);
      setCfg(c || {});
      setList(p || []);
      setStats(s || null);
      setLoadErr(false);
    } catch {
      setLoadErr(true);
    }
  };
  const loadGifts = async (status: '1' | '2' | '' = giftFilter) => {
    try {
      const d: any = await adminApi.listLotteryGifts(status || undefined, 1, 100);
      setGifts(d?.list || []);
    } catch {
      setGifts([]);
    }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { loadGifts(giftFilter); }, [giftFilter]);

  const claimGift = async (id: number) => {
    if (giftBusy) return;
    if (!confirm('确认已经把礼品交给顾客，并核销这条记录？核销后顾客端会显示已领取。')) return;
    setGiftBusy(id);
    try {
      await adminApi.claimLotteryGift(id);
      flash('已核销');
      await loadGifts(giftFilter);
    } catch (e: any) {
      flash(e?.message || '核销失败，请重试');
    } finally {
      setGiftBusy(0);
    }
  };

  const saveConfig = async () => {
    // 加载失败时 cfg 是默认的「关闭」；此时保存会把线上活动关掉
    if (loadErr) { flash('配置还没加载出来，请先点重试'); return; }
    if (boxTotal > MAX_BOX_SLOTS) { flash(`每箱总张数不能超过 ${MAX_BOX_SLOTS}，请先减少奖品张数`); return; }
    setBusy(true);
    try {
      await adminApi.updateLotteryConfig({ enabled: cfg.enabled ? 1 : 0 });
      flash('已保存');
      await load();
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const startCreate = () => setEditing({ _id: 0, ...emptyPrize });
  const startEdit = (p: any) => setEditing({
    _id: p.id,
    name: p.name,
    type: Number(p.type),
    amountYuan: centsToYuan(p.amountCents),
    minYuan: centsToYuan(p.minCents),
    maxYuan: centsToYuan(p.maxCents),
    capYuan: centsToYuan(p.capCents),
    giftDesc: p.giftDesc || '',
    boxCount: Number(p.boxCount) || 1,
    sortOrder: p.sortOrder ?? 0,
  });
  const cancelEdit = () => setEditing(null);
  const update = (field: string, value: any) => setEditing({ ...editing, [field]: value });

  const submit = async () => {
    if (!editing) return;
    const name = String(editing.name || '').trim();
    if (!name) { flash('奖品名称必填'); return; }
    const boxCount = Number(editing.boxCount);
    if (!Number.isInteger(boxCount) || boxCount < 1 || boxCount > 200) {
      flash('每箱张数填 1～200 的整数');
      return;
    }
    const type = Number(editing.type);
    const payload: any = {
      name,
      type,
      boxCount,
      sortOrder: Number(editing.sortOrder) || 0,
    };
    if (type === 0) {
      const cents = yuanToCents(editing.amountYuan);
      if (!cents) { flash('固定红包要填大于 0 的元数'); return; }
      payload.amountCents = cents;
    } else if (type === 1) {
      payload.capCents = String(editing.capYuan ?? '').trim() === '' ? null : yuanToCents(editing.capYuan);
      if (!payload.capCents) { flash('免单必须设置封顶金额（大于 0）'); return; }
    } else if (type === 2) {
      const min = yuanToCents(editing.minYuan);
      const max = yuanToCents(editing.maxYuan);
      if (!min || !max || max < min) { flash('随机红包要填 0 < 下限 ≤ 上限（元）'); return; }
      payload.minCents = min;
      payload.maxCents = max;
    } else if (type === 4) {
      payload.giftDesc = String(editing.giftDesc || '').trim();
    }
    const isEdit = !!editing._id;
    setBusy(true);
    try {
      if (isEdit) await adminApi.updateLotteryPrize(editing._id, payload);
      else await adminApi.createLotteryPrize(payload);
      setEditing(null);
      await load();
      flash(isEdit ? '已更新，下一箱生效' : '已新增，下一箱生效');
    } catch (e: any) {
      flash(e?.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (p: any) => {
    try {
      await adminApi.toggleLotteryPrize(p.id);
      await load();
      flash(p.enabled ? '已停用，下一箱生效' : '已启用，下一箱生效');
    } catch (e: any) { flash(e?.message || '操作失败'); }
  };

  const remove = async (p: any) => {
    if (!confirm(`确认删除奖品「${p.name}」？只影响下一箱；已中奖余额和待领礼品不受影响。`)) return;
    try {
      await adminApi.deleteLotteryPrize(p.id);
      await load();
      flash('已删除，下一箱生效');
    } catch (e: any) { flash(e?.message || '删除失败'); }
  };

  const resetBox = async () => {
    if (!confirm('立即换一个新箱？当前箱未抽的签会作废；已中奖余额和待领礼品不受影响。')) return;
    setBusy(true);
    try {
      await adminApi.resetLotteryBox();
      await load();
      flash('已按当前配置开好新箱');
    } catch (e: any) {
      flash(e?.message || '换箱失败');
    } finally {
      setBusy(false);
    }
  };

  const boxTotal = list
    .filter((p) => p.enabled && [0, 1, 2, 4].includes(Number(p.type)))
    .reduce((sum, p) => sum + (Number(p.boxCount) || 0), 0);
  const boxTooLarge = boxTotal > MAX_BOX_SLOTS;
  const box = stats?.box;
  const prizeDesc = (p: any) => {
    if (Number(p.type) === 0) return `固定 ${money(Number(p.amountCents) || 0)}`;
    if (Number(p.type) === 1) return p.capCents ? `返本单实付，封顶 ${money(Number(p.capCents))}` : '返本单实付，不封顶';
    if (Number(p.type) === 2) return `${money(Number(p.minCents) || 0)} ~ ${money(Number(p.maxCents) || 0)}`;
    if (Number(p.type) === 4) return p.giftDesc || '到店出示凭证给咖啡师领取';
    return '历史谢谢参与（不会再装入新箱）';
  };

  return (
    <div>
      <div className="page-title"><h2>抽奖设置</h2></div>

      {loadErr && (
        <div className="alert-card">
          <div className="row gap-1.5 items-start">
            <b className="text-brand-error">抽奖配置加载失败：</b>
            <span className="min-w-0">网络或服务异常，当前显示的不是线上配置，请勿保存。</span>
            <button className="btn btn-sm btn-ghost ml-2" onClick={load}>重试</button>
          </div>
        </div>
      )}

      <div className="card card-flush">
        <div className="card-head"><h3>活动开关</h3></div>
        <div className="p-5">
          <div className="form-row">
            <label>活动总开关</label>
            <Select
              value={cfg.enabled ? 1 : 0}
              onChange={(v) => setCfg({ ...cfg, enabled: Number(v) })}
              options={[
                { value: '1', label: '开启（会员实付后得抽奖券）' },
                { value: '0', label: '关闭（保留门票与待领礼品）' },
              ]}
              aria-label="活动总开关"
            />
          </div>
          <p className={boxTooLarge ? 'hint-warn' : 'text-3'}>
            按当前配置，每箱共 {boxTotal} 张（上限 {MAX_BOX_SLOTS}）{boxTooLarge ? '，请减少张数后再保存或换箱' : ''}。
          </p>
          <div className="form-actions">
            <button className="btn" onClick={saveConfig} disabled={busy}>保存活动配置</button>
          </div>
        </div>
      </div>

      <div className="card card-flush">
        <div className="card-head">
          <h3>当前盲盒箱</h3>
          <button className="btn btn-sm" onClick={resetBox} disabled={busy || boxTotal === 0 || boxTooLarge}>立即换新箱</button>
        </div>
        <div className="p-5">
          {box ? (
            <>
              <div className="row gap-6 wrap">
                <div><div className="text-3 text-xs">箱次</div><div className="text-lg">第 {box.round} 箱</div></div>
                <div><div className="text-3 text-xs">进度</div><div className="text-lg">已抽 {box.drawnSlots} / {box.totalSlots}</div></div>
                <div><div className="text-3 text-xs">免单</div><div className="text-lg">{box.freeOrderTotal === 0 ? '未配置' : (box.freeOrderRemaining > 0 ? '未出' : '已出')}</div></div>
                <div><div className="text-3 text-xs">神秘礼品</div><div className="text-lg">{box.giftTotal === 0 ? '未配置' : (box.giftRemaining > 0 ? '未出' : '已出')}</div></div>
              </div>
            </>
          ) : (
            <p className="text-3 mb-0">当前没有进行中的箱子。下一抽会自动开箱，也可以点右上角按当前配置立即开好一箱。</p>
          )}
        </div>
      </div>

      {stats && (
        <div className="card card-flush">
          <div className="card-head"><h3>本月实发（{stats.month}）</h3></div>
          <div className="p-5">
            <div className="row gap-6 wrap">
              <div><div className="text-3 text-xs">返余额面额</div><div className="text-lg">{money(stats.wonCents || 0)}</div></div>
              <div><div className="text-3 text-xs">参与抽奖的实收</div><div className="text-lg">{money(stats.memberRevenueCents || 0)}</div></div>
              <div><div className="text-3 text-xs">返还面额 / 实收</div><div className="text-lg">{stats.cashRatioBp == null ? '—' : `${(stats.cashRatioBp / 100).toFixed(2)}%`}</div></div>
              <div><div className="text-3 text-xs">免单 / 实物</div><div className="text-lg">{stats.freeOrders || 0} / {stats.gifts || 0}</div></div>
              <div><div className="text-3 text-xs">抽奖次数</div><div className="text-lg">{stats.draws || 0}</div></div>
            </div>
          </div>
        </div>
      )}

      <div className="card table-card">
        <div className="card-head">
          <h3>下一箱配比</h3>
          <button className="btn" onClick={startCreate}>+ 新增奖品</button>
        </div>
        <table>
          <thead><tr><th>名称</th><th>类型 / 内容</th><th>每箱张数</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{typeLabel(p.type)}<div className="text-3 text-xs">{prizeDesc(p)}</div></td>
                <td>{p.enabled ? `${Number(p.boxCount) || 0} 张` : '—'}</td>
                <td>{p.enabled ? <span className="tag tag-success">参与下一箱</span> : <span className="tag tag-gray">停用</span>}</td>
                <td>
                  <div className="row gap-2">
                    {Number(p.type) !== 3 && (
                      <>
                        <button className="btn btn-sm" onClick={() => startEdit(p)}>编辑</button>
                        <button className="btn btn-sm btn-ghost" onClick={() => toggle(p)}>{p.enabled ? '停用' : '启用'}</button>
                      </>
                    )}
                    <button className="btn btn-sm btn-ghost is-danger" onClick={() => remove(p)}>删除</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有奖品，点右上角添加第一个奖品。</div>}
      </div>

      <div className="card table-card">
        <div className="card-head">
          <h3>礼品核销（到店领取）</h3>
          <div className="row gap-2">
            {[{ v: '1', t: '待领取' }, { v: '2', t: '已领取' }, { v: '', t: '全部' }].map((x) => (
              <button
                key={x.v}
                type="button"
                className={'btn btn-sm ' + (giftFilter === x.v ? '' : 'btn-ghost')}
                onClick={() => setGiftFilter(x.v as any)}
              >{x.t}</button>
            ))}
          </div>
        </div>
        <table>
          <thead><tr><th>中奖时间</th><th>顾客</th><th>礼品</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {gifts.map((g) => (
              <tr key={g.id}>
                <td className="text-3 whitespace-nowrap">{dtLabel(g.createdAt)}</td>
                <td>{g.nickname || `#${g.userId}`}{g.phoneTail ? `（尾号${g.phoneTail}）` : ''}</td>
                <td>{g.prizeName}{g.giftDesc ? <div className="text-3 text-xs">{g.giftDesc}</div> : null}</td>
                <td>{Number(g.giftStatus) === 2 ? <span className="tag tag-success">已领取</span> : <span className="tag tag-warning">待领取</span>}</td>
                <td>
                  {Number(g.giftStatus) === 1
                    ? <button className="btn btn-sm" onClick={() => claimGift(g.id)} disabled={!!giftBusy}>{giftBusy === g.id ? '核销中…' : '核销领取'}</button>
                    : <span className="text-3 text-xs">{g.claimedAt ? dtLabel(g.claimedAt) : '—'}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {gifts.length === 0 && <div className="empty-state">暂无礼品记录。顾客抽中实物礼品后会出现在这里。</div>}
      </div>

      <Modal
        open={!!editing}
        title={editing?._id ? '编辑奖品' : '新增奖品'}
        onClose={cancelEdit}
        footer={<>
          <button type="button" className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={busy}>取消</button>
          <button type="button" className="btn btn-sm" onClick={submit} disabled={busy}>保存</button>
        </>}
      >
        {editing && (
          <>
            <div className="form-row"><label>奖品类型</label>
              <Select
                value={editing.type}
                onChange={(v) => update('type', Number(v))}
                options={PRIZE_TYPES.map((t) => ({ value: String(t.value), label: t.label }))}
                aria-label="奖品类型"
              />
            </div>
            <div className="form-row"><label>奖品名称 *</label><input value={editing.name} onChange={(e) => update('name', e.target.value)} placeholder="如：随机小红包" /></div>
            {Number(editing.type) === 0 && (
              <div className="form-row"><label>固定金额（元）*</label><input type="number" min="0" step="0.01" value={editing.amountYuan} onChange={(e) => update('amountYuan', e.target.value)} placeholder="如：2" /></div>
            )}
            {Number(editing.type) === 1 && (
              <div className="form-row"><label>免单封顶（元，必填）</label><input type="number" min="0" step="0.01" value={editing.capYuan} onChange={(e) => update('capYuan', e.target.value)} placeholder="如：30" />
              </div>
            )}
            {Number(editing.type) === 2 && (
              <>
                <div className="form-row"><label>随机下限（元）*</label><input type="number" min="0" step="0.01" value={editing.minYuan} onChange={(e) => update('minYuan', e.target.value)} placeholder="如：0.88" /></div>
                <div className="form-row"><label>随机上限（元）*</label><input type="number" min="0" step="0.01" value={editing.maxYuan} onChange={(e) => update('maxYuan', e.target.value)} placeholder="如：2.88" /></div>
              </>
            )}
            {Number(editing.type) === 4 && (
              <div className="form-row"><label>礼品领取说明</label><input value={editing.giftDesc} onChange={(e) => update('giftDesc', e.target.value)} placeholder="到店出示给咖啡师领取" />
              </div>
            )}
            <div className="form-row">
              <label>每箱张数 *</label>
              <input type="number" min="1" max="200" step="1" value={editing.boxCount} onChange={(e) => update('boxCount', e.target.value)} />
            </div>
            <div className="form-row"><label>排序（小的靠前展示）</label><input type="number" value={editing.sortOrder} onChange={(e) => update('sortOrder', e.target.value)} /></div>
          </>
        )}
      </Modal>
      {toast}
    </div>
  );
};

export default Lottery;
