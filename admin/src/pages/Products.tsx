import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../api';
import { money } from '../utils/format';

const Products = () => {
  const [list, setList] = useState<any[]>([]);
  const nav = useNavigate();
  const load = () => adminApi.listProducts().then((d: any) => setList(d || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const toggle = async (p: any) => {
    await adminApi.toggleProduct(p.id);
    load();
  };

  return (
    <div>
      <div className="page-title">
        <h2>产品管理</h2>
        <button className="btn" onClick={() => nav('/products/new')}>+ 新增产品</button>
      </div>
      <div className="card table-card">
        <table>
          <thead><tr><th>ID</th><th>名称</th><th>分类</th><th>价格</th><th>状态</th><th>排序</th><th>操作</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.id}</td>
                <td>{p.name}</td>
                <td>{p.categoryRel?.name || <span className="text-3">未分类</span>}</td>
                <td>{money(p.basePrice)}</td>
                <td>{p.isActive ? <span className="tag tag-success">在售</span> : <span className="tag tag-gray">下架</span>}</td>
                <td>{p.sortOrder}</td>
                <td>
                  <div className="row gap-2">
                    <button className="btn btn-sm" onClick={() => nav(`/products/${p.id}/edit`)}>编辑</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => toggle(p)}>{p.isActive ? '下架' : '上架'}</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <div className="empty-state">还没有产品，点右上角新增第一个。</div>}
      </div>
    </div>
  );
};

export default Products;
