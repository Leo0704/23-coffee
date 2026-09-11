/**
 * alert 纯逻辑单测：资金告警出口的"永不抛错"契约 + URL 校验。
 * axios 用 mock adapter 替身，不发真网络请求。
 */
import axios from 'axios';
import { sendAlert } from './alert';

// 用 mock adapter 偷换全局 axios 实例的发送层（alert.ts 内部 axios.create 的实例各自独立，
// 这里直接对 http 模块不可行 → 改为对 axios 原型注入 adapter，create 出的实例会继承默认 adapter）
axios.defaults.adapter = async (config: any) => {
  const url = config.url || '';
  if (url.includes('fail')) throw new Error('network down');
  if (url.includes('reject')) return { data: { errcode: 93000, errmsg: 'invalid webhook' }, status: 200, statusText: 'OK', headers: {}, config };
  return { data: { errcode: 0 }, status: 200, statusText: 'OK', headers: {}, config };
};

describe('sendAlert（P1-5 资金告警出口）', () => {
  const OK_URL = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc-123';
  afterEach(() => { delete process.env.ALERT_WECOM_WEBHOOK; });

  it('未配置 webhook 时静默 no-op（返回 false、不抛错）', async () => {
    await expect(sendAlert('t', 'd')).resolves.toBe(false);
  });

  it('配置了非企业微信地址：拒绝发送、不抛错（防把密钥发去别处）', async () => {
    process.env.ALERT_WECOM_WEBHOOK = 'https://evil.example.com/hook?key=x';
    await expect(sendAlert('t', 'd')).resolves.toBe(false);
  });

  it('网络故障：吞掉异常返回 false，绝不影响业务链路', async () => {
    process.env.ALERT_WECOM_WEBHOOK = OK_URL.replace('abc-123', 'fail');
    await expect(sendAlert('t', 'd')).resolves.toBe(false);
  });

  it('企业微信返回非 0 errcode：视为失败但不抛错', async () => {
    process.env.ALERT_WECOM_WEBHOOK = OK_URL.replace('abc-123', 'reject');
    await expect(sendAlert('t', 'd')).resolves.toBe(false);
  });

  it('成功路径：errcode=0 返回 true', async () => {
    process.env.ALERT_WECOM_WEBHOOK = OK_URL;
    await expect(sendAlert('对账提醒', '2 条漂移')).resolves.toBe(true);
  });
});
