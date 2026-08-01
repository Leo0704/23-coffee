import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../api';

const Works = () => {
  const [list, setList] = useState<any[]>([]);
  const nav = useNavigate();
  const load = () => adminApi.listWorks().then((d: any) => setList(d || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const remove = async (w: any) => {
    if (!confirm(`下架《${w.title}》？`)) return;
    await adminApi.updateWork(w.id, { isActive: 0 });
    load();
  };

  const restore = async (w: any) => {
    await adminApi.updateWork(w.id, { isActive: 1 });
    load();
  };

  return (
    <div>
      <div className="page-title">
        <h2>作品集管理</h2>
        <button className="btn" onClick={() => nav('/works/new')}>+ 新增作品</button>
      </div>
      <div className="card table-card">
        <table>
          <thead><tr><th>ID</th><th>作品名</th><th>日期</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((w) => (
              <tr key={w.id}>
                <td>{w.id}</td>
                <td>{w.title}</td>
                <td>{w.workDate?.slice(0, 10) || '-'}</td>
                <td>{w.sortOrder}</td>
                <td>{w.isActive ? <span className="tag tag-success">展示中</span> : <span className="tag tag-gray">已下架</span>}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => nav(`/works/${w.id}/edit`)}>编辑</button>
                    {w.isActive
                      ? <button className="btn btn-sm btn-ghost" onClick={() => remove(w)}>下架</button>
                      : <button className="btn btn-sm btn-ghost" onClick={() => restore(w)}>重新上架</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有作品，点右上角新增第一件。</div>}
      </div>
    </div>
  );
};

export default Works;
