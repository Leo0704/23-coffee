import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { adminApi } from '../api';

const DEFAULT_OPTIONS = ['芒果', '葡萄', '蓝莓', '草莓', '树莓', '水蜜桃'];

const Customize = () => {
  const [options, setOptions] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    adminApi.getShop().then((s: any) => {
      setOptions(Array.isArray(s.fillingOptions) && s.fillingOptions.length > 0 ? s.fillingOptions : DEFAULT_OPTIONS);
    }).catch(() => {});
  }, []);

  const add = () => {
    const name = input.trim();
    if (!name) return;
    if (options.includes(name)) { setInput(''); return; }
    setOptions([...options, name]);
    setInput('');
    setDirty(true);
  };

  const remove = (name: string) => {
    setOptions(options.filter((o) => o !== name));
    setDirty(true);
  };

  const save = async () => {
    const list = options.length > 0 ? options : null;
    await adminApi.updateShop({ fillingOptions: list });
    setSaved(true);
    setDirty(false);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div>
      <div className="page-title"><h2>定制设置</h2></div>
      <div className="card form-card">
        <div className="card-head"><h3>夹层选项</h3></div>
        <div className="p-5">
          <p className="text-3 mt-0">
            顾客在小程序下单时，可从下面这些水果中选择两层夹心。季节变了直接在这里增删，保存后顾客端立即生效。
          </p>
          <div className="chips">
            {options.length === 0 && <span className="text-3">还没有选项，添加第一个吧</span>}
            {options.map((o) => (
              <span key={o} className="tag">
                {o}
                <button type="button" className="chip-del" onClick={() => remove(o)} title="删除">×</button>
              </span>
            ))}
          </div>
          <div className="row mt-4" style={{ maxWidth: 420 }}>
            <input
              className="input"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
              placeholder="如：荔枝（当季水果）"
            />
            <button className="btn btn-sm" onClick={add}><Plus size={14} />添加</button>
          </div>
          <div className="form-actions">
            <button className="btn" onClick={save} disabled={!dirty}>保存</button>
            {saved && <span className="tag tag-success self-center">已保存</span>}
            {!dirty && !saved && <span className="text-3 self-center">有改动时才能保存</span>}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Customize;
