import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { money } from '../utils/format';
import { useToast } from '../components/Toast';
import Pager from '../components/Pager';

const PAGE_SIZE = 20;
const fmtYuan = (cents?: number | null) => ((cents || 0) / 100).toFixed(2);

// 会员中心：会员列表（按累计消费/积分/成长值排序）+ 手动调分 + 手动发券 + 详情抽屉
const MemberCenter = () => {
  const [list, setList] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState('spent');
  const [levels, setLevels] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [dash, setDash] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null);
  const [adjust, setAdjust] = useState<{ userId: number; name: string } | null>(null);
  const [adjustForm, setAdjustForm] = useState({ change: '', note: '' });
  const [grant, setGrant] = useState<{ userId: number; name: string } | null>(null);
  const [grantTemplateId, setGrantTemplateId] = useState(0);
  const { flash, node: toast } = useToast();

  const load = () => adminApi.listMembers({ sort, page, pageSize: PAGE_SIZE })
    .then((d: any) => { setList(d?.list || []); setTotal(d?.total || 0); })
    .catch(() => {});
  useEffect(() => { load(); }, [sort, page]);
  useEffect(() => {
    adminApi.memberDashboard().then((d: any) => setDash(d)).catch(() => {});
    adminApi.listMemberLevels().then((d: any) => setLevels(d || [])).catch(() => {});
    adminApi.listCouponTemplates().then((d: any) => setTemplates(d || [])).catch(() => {});
  }, []);

  const submitAdjust = async (e: any) => {
    e.preventDefault();
    const change = Number(adjustForm.change);
    if (!Number.isInteger(change) || change === 0) { flash('积分变动值无效'); return; }
    try {
      await adminApi.adjustPoints(adjust!.userId, { change, note: adjustForm.note });
      flash('已调整');
      setAdjust(null); setAdjustForm({ change: '', note: '' });
      load();
    } catch (err: any) { flash(err?.message || '调整失败'); }
  };

  const submitGrant = async (e: any) => {
    e.preventDefault();
    if (!grantTemplateId) { flash('请选择券模板'); return; }
    try {
      const r: any = await adminApi.grantCoupon({ userIds: [grant!.userId], templateId: grantTemplateId });
      flash(r?.granted ? '发券成功' : '发放失败');
      setGrant(null);
    } catch (err: any) { flash(err?.message || '发放失败'); }
  };

  const openDetail = async (userId: number) => {
    try {
      const d: any = await adminApi.memberDetail(userId);
      setDetail(d);
    } catch (err: any) { flash(err?.message || '加载失败'); }
  };

  const toggleRuleIdx = (i: number) => setSort(i === 0 ? 'spent' : sort);

  return (
    <div>
      {toast}
      <div className="page-title"><h2>会员中心</h2></div>

      {/* 看板 */}
      {dash && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
          <div className="card card-flush p-3"><div className="text-3 text-xs">会员数</div><div className="text-2xl font-bold text-brand-main">{dash.memberCount}</div></div>
          <div className="card card-flush p-3"><div className="text-3 text-xs">累计发放积分</div><div className="text-2xl font-bold">{dash.pointsEarned}</div></div>
          <div className="card card-flush p-3"><div className="text-3 text-xs">累计消耗积分</div><div className="text-2xl font-bold">{dash.pointsSpent}</div></div>
          <div className="card card-flush p-3"><div className="text-3 text-xs">券核销 / 发放</div><div className="text-2xl font-bold">{dash.couponsUsed} / {dash.couponsGranted}</div></div>
        </div>
      )}

      <div className="flex items-center gap-2 mb-2 flex-wrap">
        <select className="input" style={{ width: 160 }} value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }}>
          <option value="spent">按累计消费排序</option>
          <option value="points">按可用积分排序</option>
          <option value="growth">按成长值排序</option>
          <option value="recent">按注册时间排序</option>
        </select>
        <span className="text-3 text-xs">共 {total} 位会员</span>
      </div>

      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>会员</th>
              <th>等级</th>
              <th>可用积分</th>
              <th>冻结中</th>
              <th>成长值</th>
              <th>累计消费</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((m) => (
              <tr key={m.id}>
                <td>
                  <button className="link" onClick={() => openDetail(m.id)}>{m.nickname || `用户 ${m.id}`}</button>
                  <span className="text-3 text-xs ml-1">{m.phoneTail ? `尾号 ${m.phoneTail}` : ''}</span>
                </td>
                <td>{m.account?.level ? <span className="tag">{m.account.level.name}</span> : <span className="text-3">未入会</span>}</td>
                <td className="tabular-nums">{m.account?.points ?? 0}</td>
                <td className="tabular-nums text-3">{m.account?.pointsOccupied ?? 0}</td>
                <td className="tabular-nums">{m.account?.growthValue ?? 0}</td>
                <td className="tabular-nums whitespace-nowrap">{money(m.account?.totalSpent ?? 0)}</td>
                <td className="whitespace-nowrap">
                  <button className="btn btn-sm mr-1" onClick={() => setAdjust({ userId: m.id, name: m.nickname || `用户${m.id}` })} disabled={!m.account}>调分</button>
                  <button className="btn btn-sm" onClick={() => setGrant({ userId: m.id, name: m.nickname || `用户${m.id}` })} disabled={!m.account}>发券</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有绑定手机号的会员。顾客下单并授权手机号后自动入会。</div>}
        {total > PAGE_SIZE && <Pager page={page} total={total} hasMore={page * PAGE_SIZE < total} onChange={setPage} />}
      </div>

      {/* 调分弹窗 */}
      {adjust && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => setAdjust(null)}>
          <form className="card p-4 w-80" onClick={(e) => e.stopPropagation()} onSubmit={submitAdjust}>
            <h3 className="font-bold mb-2">给「{adjust.name}」调分</h3>
            <label className="block text-xs text-3 mb-1">变动积分（正=发放，负=扣减）</label>
            <input className="input w-full mb-2" type="number" step="1" value={adjustForm.change}
              onChange={(e) => setAdjustForm({ ...adjustForm, change: e.target.value })} placeholder="如 100 或 -50" required />
            <label className="block text-xs text-3 mb-1">原因（必填留痕）</label>
            <input className="input w-full mb-3" value={adjustForm.note}
              onChange={(e) => setAdjustForm({ ...adjustForm, note: e.target.value })} placeholder="如 双十一活动补发" required />
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn" onClick={() => setAdjust(null)}>取消</button>
              <button className="btn btn-primary">确认</button>
            </div>
          </form>
        </div>
      )}

      {/* 发券弹窗 */}
      {grant && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={() => setGrant(null)}>
          <form className="card p-4 w-80" onClick={(e) => e.stopPropagation()} onSubmit={submitGrant}>
            <h3 className="font-bold mb-2">给「{grant.name}」发券</h3>
            <select className="input w-full mb-3" value={grantTemplateId} onChange={(e) => setGrantTemplateId(Number(e.target.value))}>
              <option value={0}>选择券模板…</option>
              {templates.filter((t) => t.isActive === 1).map((t) => (
                <option key={t.id} value={t.id}>{t.name}（已发 {t.issuedCount}{t.totalLimit ? `/${t.totalLimit}` : ''}）</option>
              ))}
            </select>
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn" onClick={() => setGrant(null)}>取消</button>
              <button className="btn btn-primary">发放</button>
            </div>
          </form>
        </div>
      )}

      {/* 详情弹窗 */}
      {detail && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 overflow-auto py-8" onClick={() => setDetail(null)}>
          <div className="card p-4 w-[640px] max-w-[92vw]" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-start mb-3">
              <h3 className="font-bold">{detail.user?.nickname || `用户 ${detail.user?.id}`} · 会员详情</h3>
              <button className="btn btn-sm" onClick={() => setDetail(null)}>关闭</button>
            </div>
            {detail.account ? (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
                <div><div className="text-3 text-xs">等级</div><b>{detail.account.level?.name || '—'}</b></div>
                <div><div className="text-3 text-xs">可用积分</div><b>{detail.account.points}</b></div>
                <div><div className="text-3 text-xs">成长值</div><b>{detail.account.growthValue}</b></div>
                <div><div className="text-3 text-xs">累计消费</div><b>{money(detail.account.totalSpent)}</b></div>
              </div>
            ) : (
              <p className="text-3 mb-3">该用户还未生成会员账户。</p>
            )}
            {detail.tags?.length > 0 && (
              <div className="mb-3">{detail.tags.map((t: any) => <span key={t.id} className="tag mr-1">{t.name}</span>)}</div>
            )}
            <div className="text-xs font-bold text-3 mb-1">最近积分流水</div>
            <div className="max-h-40 overflow-auto mb-3">
              {(detail.pointLogs || []).map((l: any) => (
                <div key={l.id} className="flex justify-between text-sm py-1 border-b border-gray-100">
                  <span className="text-3">{l.reason} · {String(l.createdAt).slice(0, 16).replace('T', ' ')}</span>
                  <b className={l.changeAmount > 0 ? 'text-green-600' : 'text-red-600'}>{l.changeAmount > 0 ? '+' : ''}{l.changeAmount}</b>
                </div>
              ))}
              {!(detail.pointLogs || []).length && <p className="text-3 text-sm">无</p>}
            </div>
            <div className="text-xs font-bold text-3 mb-1">名下券</div>
            <div className="max-h-40 overflow-auto">
              {(detail.coupons || []).map((c: any) => (
                <div key={c.id} className="flex justify-between text-sm py-1 border-b border-gray-100">
                  <span>{c.template?.name}</span>
                  <span className="text-3">{['未用', '占用中', '已用', '过期', '作废'][c.status - 1] || c.status} · 至 {String(c.expireAt).slice(0, 10)}</span>
                </div>
              ))}
              {!(detail.coupons || []).length && <p className="text-3 text-sm">无</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MemberCenter;
