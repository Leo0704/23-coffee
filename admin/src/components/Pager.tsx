const Pager = ({ page, total, hasMore, onChange }: { page: number; total: number; hasMore: boolean; onChange: (p: number) => void }) => {
  const pages = Math.max(1, Math.ceil(total / 20));
  return (
    <div className="row mt-4 px-5 pb-5 justify-between">
      <span className="text-3 self-center">共 {total} 条 · 第 {page}/{pages} 页</span>
      <div className="row">
        <button className="btn btn-sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>上一页</button>
        <button className="btn btn-sm" disabled={!hasMore} onClick={() => onChange(page + 1)}>下一页</button>
      </div>
    </div>
  );
};

export default Pager;