/**
 * 上传模块单测（综合评估报告阶段二-11：upload 是文件攻击面，此前 0 测试）。
 * 直接打 controller 方法（不启 Nest 容器），fs 用临时目录承接 process.cwd()——
 * controller 里所有路径都从 process.cwd() 拼，单测里 chdir 到临时目录即可隔离。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { UploadController } from './upload.controller';
import { BizError } from '../../common/exceptions/biz-error.exception';

const JPEG_1PX = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const NOT_IMAGE = Buffer.from('<html><script>alert(1)</script></html>');

describe('UploadController（文件攻击面）', () => {
  let ctrl: UploadController;
  let tmp: string;
  const origCwd = process.cwd();
  const admin = { id: 1, role: 2 };

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-test-'));
    process.chdir(tmp);
  });
  afterAll(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  beforeEach(() => {
    ctrl = new UploadController();
  });

  // ---------- 越权 ----------
  it('非管理员上传 → PERMISSION_DENIED', () => {
    expect(() => ctrl.localUpload({ id: 9, role: 1 }, { sub: 'products', dataUrl: `data:image/png;base64,${PNG_HEAD.toString('base64')}` }))
      .toThrow(BizError);
  });
  it('非管理员删图 → PERMISSION_DENIED', () => {
    expect(() => ctrl.localRemove({ id: 9, role: 1 }, { sub: 'products', url: '/uploads/products/x.png' })).toThrow(BizError);
  });
  it('非管理员列图 → PERMISSION_DENIED', () => {
    expect(() => ctrl.list({ id: 9, role: 1 })).toThrow(BizError);
  });

  // ---------- 内容校验 ----------
  it('dataUrl 格式错误 → VALIDATION_ERROR', () => {
    expect(() => ctrl.localUpload(admin, { sub: 'products', dataUrl: 'not-a-dataurl' })).toThrow(BizError);
  });
  it('声明 mime 合法但魔数不是图片（HTML 伪装 .jpg）→ 拒绝', () => {
    const evil = `data:image/jpeg;base64,${NOT_IMAGE.toString('base64')}`;
    expect(() => ctrl.localUpload(admin, { sub: 'products', dataUrl: evil })).toThrow(/魔数/);
  });
  it('空 payload（base64 为空）→ 拒绝', () => {
    // 空字符串仍能匹配 dataUrl 正则（payload 为空串）→ 走 buf.length===0 分支
    expect(() => ctrl.localUpload(admin, { sub: 'products', dataUrl: 'data:image/png;base64' })).toThrow(/格式错误/);
  });
  it('超过 10MB → 拒绝', () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x89);
    const head = Buffer.concat([PNG_HEAD, big]);
    expect(() => ctrl.localUpload(admin, { sub: 'products', dataUrl: `data:image/png;base64,${head.toString('base64')}` })).toThrow(/超过/);
  });

  // ---------- 正常路径 ----------
  it('合法 JPEG 上传：随机文件名 + 按真实魔数定扩展名', () => {
    const r = ctrl.localUpload(admin, { sub: 'products', dataUrl: `data:image/jpeg;base64,${JPEG_1PX.toString('base64')}`, filename: 'a/b/c?name' });
    expect(r.url).toMatch(/^\/uploads\/products\/\d+_[0-9a-f]{16}_a_b_c_name\.jpg$/);
    expect(fs.existsSync(path.join(tmp, 'uploads/products', path.basename(r.url)))).toBe(true);
  });
  it('png 魔数 + 声明 jpeg：按真实魔数定扩展名（不信客户端 mime）', () => {
    const r = ctrl.localUpload(admin, { sub: 'products', dataUrl: `data:image/jpeg;base64,${PNG_HEAD.toString('base64')}` });
    expect(r.url.endsWith('.png')).toBe(true);
    expect(r.mime).toBe('image/png');
  });

  // ---------- 删除的三重路径穿越防护 ----------
  beforeEach(() => {
    fs.mkdirSync(path.join(tmp, 'uploads/products'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'uploads/products/ok.png'), PNG_HEAD);
  });
  it('url 不以 /uploads/{sub}/ 开头 → 拒绝', () => {
    expect(() => ctrl.localRemove(admin, { sub: 'products', url: '/etc/passwd' })).toThrow(BizError);
  });
  it('url 含 .. → 拒绝', () => {
    expect(() => ctrl.localRemove(admin, { sub: 'products', url: '/uploads/products/../../secret.txt' })).toThrow(BizError);
  });
  it('url 含子目录分隔符 → 拒绝', () => {
    expect(() => ctrl.localRemove(admin, { sub: 'products', url: '/uploads/products/sub/x.png' })).toThrow(BizError);
  });
  it('合法删除 → ok:true 且文件消失；再删一次幂等 ok:false', () => {
    expect(ctrl.localRemove(admin, { sub: 'products', url: '/uploads/products/ok.png' })).toEqual({ ok: true, url: '/uploads/products/ok.png' });
    expect(fs.existsSync(path.join(tmp, 'uploads/products/ok.png'))).toBe(false);
    expect(ctrl.localRemove(admin, { sub: 'products', url: '/uploads/products/ok.png' })).toMatchObject({ ok: false });
  });

  // ---------- list 白名单 ----------
  it('list 只允许 products 子目录', () => {
    expect(ctrl.list(admin, 'evil')).toMatchObject({ urls: [], error: 'sub 必须是 products' });
    expect(ctrl.list(admin).count).toBeGreaterThanOrEqual(0);
  });
});
