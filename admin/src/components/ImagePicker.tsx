import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { adminApi } from '../api';

interface Props {
  open: boolean;
  onClose: () => void;
  onPick: (url: string) => void;
  sub?: 'products';
  title?: string;
}

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_SIZE = 10 * 1024 * 1024;

const ImagePicker = ({ open, onClose, onPick, sub = 'products', title = '从已上传图片选择' }: Props) => {
  const [urls, setUrls] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadList = () => {
    setLoading(true);
    setError('');
    adminApi
      .listImages(sub)
      .then((d: any) => setUrls(d?.urls || []))
      .catch((e) => setError(e?.message || '加载失败'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!open) return;
    loadList();
  }, [open, sub, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const handleFile = async (file: File) => {
    if (!ALLOWED_MIME.includes(file.type)) {
      setError('只支持 jpg / png / webp / gif');
      return;
    }
    if (file.size > MAX_SIZE) {
      setError(`文件超过 ${MAX_SIZE / 1024 / 1024}MB`);
      return;
    }
    setError('');
    setUploading(true);
    try {
      const dataUrl: string = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.readAsDataURL(file);
      });
      // 不带 base64 头的话补上
      const fullDataUrl = dataUrl.includes(',') ? dataUrl : `data:${file.type};base64,${dataUrl}`;
      const res: any = await adminApi.uploadImage(sub, fullDataUrl, file.name.replace(/\.[^.]+$/, ''));
      if (res?.url) {
        setReloadKey((k) => k + 1);
      } else {
        setError(res?.error || '上传失败');
      }
    } catch (e: any) {
      setError(e?.message || '上传失败');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
  };

  const onDelete = async (e: React.MouseEvent, url: string) => {
    e.stopPropagation();
    if (!confirm(`删除 ${url.split('/').pop()}？\n如果还有商品在用这张图，那个商品的图片会裂开（后台不会自动替换）。`)) return;
    try {
      await adminApi.removeImage(sub, url);
      setReloadKey((k) => k + 1);
    } catch (err: any) {
      setError(err?.message || '删除失败');
    }
  };

  return (
    <div className="picker-mask" onClick={onClose}>
      <div className="picker-card" onClick={(e) => e.stopPropagation()}>
        <div className="picker-head">
          <span className="picker-title">{title}</span>
          <span className="picker-count" onClick={() => setReloadKey((k) => k + 1)} title="刷新">
            <RefreshCw size={12} className="inline-block align-text-bottom mr-0.5" /> 刷新
          </span>
          <span className="picker-count">共 {urls.length} 张</span>
          <button className="btn btn-sm" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            {uploading ? '上传中…' : '+ 上传图片'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={onFileChange}
            className="hidden"
          />
          <button className="btn btn-sm btn-ghost" onClick={onClose}>关闭</button>
        </div>
        <div className="picker-body">
          {loading && <div className="picker-empty">加载中…</div>}
          {error && <div className="picker-empty picker-err">{error}</div>}
          {!loading && !error && urls.length === 0 && (
            <div className="picker-empty">
              <div>这个目录还没有图片</div>
              <div className="text-3 mt-2">
                点右上「+ 上传图片」从电脑选，或把图放到 <code>backend/uploads/{sub}/</code> 目录
              </div>
            </div>
          )}
          {!loading && urls.length > 0 && (
            <div className="picker-grid">
              {urls.map((u) => (
                <div key={u} className="picker-item" onClick={() => { onPick(u); onClose(); }}>
                  <img src={u} alt="" />
                  <button
                    type="button"
                    className="picker-item-del"
                    onClick={(e) => onDelete(e, u)}
                    title="删除"
                  >×</button>
                  <div className="picker-name">{u.split('/').pop()}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ImagePicker;
