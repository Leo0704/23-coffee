import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../components/Toast';

/**
 * 堂食桌码：一张桌贴一个码，顾客扫码进小程序自动带上桌号。
 *
 * 页面只有两件事——告诉店主「先填桌数」「点一下生成」，然后把码打印出来。
 * 没做「下载全部」的打包 zip：店主实际是拿浏览器打印（Ctrl/Cmd+P）或右键另存，
 * 加一个 zip 依赖反而多一份要维护的东西。
 */
const DineCodes = () => {
  const [data, setData] = useState<any>({ tableCount: 0, tables: [] });
  const [busy, setBusy] = useState(false);
  // 加载失败必须单独标出来：data 初值是 tableCount:0，不区分的话断网会显示成
  // 「还没设置桌数」，店主跑去店铺设置乱改一通，而问题其实在网络。
  const [loadError, setLoadError] = useState(false);
  // 生成后 URL 不变（覆盖同一文件），浏览器会缓存旧图 → 用版本号强制重新拉
  const [v, setV] = useState(0);
  const { flash, node: toast } = useToast();

  const load = () =>
    adminApi.listDineCodes()
      .then((d: any) => { setData(d); setLoadError(false); })
      .catch(() => setLoadError(true));

  useEffect(() => { load(); }, []);

  const run = async (body: { tableNo?: number; force?: number }, okText: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const r: any = await adminApi.generateDineCodes(body);
      if (r?.failed?.length) {
        flash(`生成完成，但 ${r.failed.join('、')} 号桌失败，可再点一次重试`);
      } else {
        flash(okText);
      }
      setV((x) => x + 1);
      await load();
    } catch (e: any) {
      flash(e?.message || '生成失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const tables = data.tables || [];
  const missing = tables.filter((t: any) => !t.url).length;

  // 重新生成会覆盖旧图：已打印的桌码会失效，必须让店主确认；没生成过的直接生成。
  const regenerateOne = (t: any) => {
    if (t.url && !confirm(`重新生成 ${t.tableNo} 号桌码会覆盖旧图，已经打印的旧码会失效。确认？`)) return;
    run({ tableNo: t.tableNo, force: 1 }, t.url ? `${t.tableNo} 号桌已重新生成` : `${t.tableNo} 号桌已生成`);
  };
  const regenerateAll = () => {
    if (!confirm('重新生成会覆盖全部桌码，已经打印的旧码会失效。确认全部重做？')) return;
    run({ force: 1 }, '全部桌码已重新生成');
  };

  return (
    <div>
      <div className="page-title"><h2>堂食桌码</h2></div>

      {loadError ? (
        <div className="card">
          <div className="empty-state">
            桌码列表加载失败（网络或后端异常）。<button className="btn btn-sm ml-2" onClick={load}>重试</button>
          </div>
        </div>
      ) : data.tableCount === 0 ? (
        <div className="card">
          <div className="empty-state">
            还没设置桌数。请先到 <b>店铺设置</b> 里填写「堂食桌数」，保存后再回来生成桌码。
          </div>
        </div>
      ) : (
        <>
          <div className="card">
            <div className="p-5 flex items-center gap-3 flex-wrap">
              <span>本店共 <b>{data.tableCount}</b> 张桌，已生成 <b>{tables.length - missing}</b> 张{missing ? `，还差 ${missing} 张` : ''}。</span>
              <button className="btn btn-sm" disabled={busy || missing === 0} onClick={() => run({}, '缺失的桌码已补齐')}>
                {busy ? '生成中…' : '生成缺失的桌码'}
              </button>
              <button className="btn btn-sm btn-ghost" disabled={busy} onClick={regenerateAll}>
                全部重新生成
              </button>
            </div>
          </div>

          <div className="card table-card">
            <div className="card-head">
              <h3>桌码（右键另存或直接打印，贴到对应桌上）</h3>
            </div>
            <div className="p-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {tables.map((t: any) => (
                <div key={t.tableNo} className="border border-brand-border rounded-lg p-3 flex flex-col items-center gap-2">
                  <div className="font-medium">{t.tableNo} 号桌</div>
                  {t.url ? (
                    <>
                      <img src={`${t.url}?v=${v}`} alt={`${t.tableNo} 号桌码`} className="w-40 h-40 object-contain" />
                      <a className="btn btn-sm btn-ghost" href={`${t.url}?v=${v}`} download={`桌码-${t.tableNo}.png`}>下载</a>
                    </>
                  ) : (
                    <div className="text-3 text-xs text-center py-10">还没生成</div>
                  )}
                  <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => regenerateOne(t)}>
                    {t.url ? '重新生成' : '生成'}
                  </button>
                </div>
              ))}
            </div>
          </div>

        </>
      )}
      {toast}
    </div>
  );
};

export default DineCodes;