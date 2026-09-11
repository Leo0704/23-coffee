/**
 * 资金/账务异常外部告警出口（综合评估报告 P1-5）。
 *
 * 为什么要有：此前「待人工退款」「对账漂移」的唯一出口是站内信——店主不打开后台就看不见，
 * 而且 DB 挂了告警一起挂（发信与生产同库同进程）。本模块把三类事件往外推一条 webhook：
 *
 *   - 待人工退款（payment.journalManualRefundable / job.remindManualRefunds）
 *   - 对账漂移（job.reconcileDaily）
 *   - 队列任务重试耗尽（notification.worker / material.worker 的 failed 事件）
 *
 * 设计约束：
 *   - 企业微信群机器人 webhook（成本最低，店主流行的就是它）；未配置 ALERT_WECOM_WEBHOOK 时
 *     本模块是 no-op，不报错、不重试、不阻塞业务——告警失败绝不能反过来影响收钱链路。
 *   - 全程 try/catch + 3s 超时 + 只发一次：fire-and-forget。告警丢了顶多晚发现，
 *     不能因为它把回调处理拖死。
 *   - 用全局 axios 实例：模块加载期创建，避开 Nest 依赖注入，让纯 Node 脚本（job）也能直接调。
 *   - sendAlert 不抛错的契约靠返回 boolean 表达，单元测试断言它（见 alert.spec.ts）。
 */
import axios, { AxiosInstance } from 'axios';
import { getLogger } from '../logger/logger';

const log = getLogger('Alert');

// 惰性创建：axios.create 会快照当时的 defaults（含测试注入的 mock adapter），
// 模块加载期创建会锁死默认 adapter，测试无法替身。首次调用时再建。
let http: AxiosInstance | null = null;
function http_() {
  if (!http) http = axios.create({ timeout: 3000 });
  return http;
}

/** 企业微信机器人 markdown 消息体。格式不对时企业微信回 errcode 非 0——同样静默留日志。 */
function toMarkdown(title: string, detail: string): any {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  // 截断：企业微信 markdown 上限 4096 字节，超长直接被拒；对账明细可能很长
  const body = `**${title}**\n${detail}`.slice(0, 1800);
  return { msgtype: 'markdown', markdown: { content: `${body}\n> ${now} · 23COFFEE` } };
}

/**
 * 发一条资金类告警。永不抛错、永不重试（资金告警走"多出口冗余"：站内信照发 + webhook 尽力而为，
 * webhook 单点失败靠日志兜底，不做队列重试——告警链路自己再进队列就是把故障半径扩大）。
 * @returns 是否成功送达（仅供测试与调用方日志判断）
 */
export async function sendAlert(title: string, detail: string): Promise<boolean> {
  const url = process.env.ALERT_WECOM_WEBHOOK || '';
  if (!url) return false; // 未配置：静默跳过（开发环境/未启用告警是合法状态）
  if (!/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[\w-]+$/.test(url)) {
    // 配了但不像企业微信 webhook：只警告一次的成本可接受，避免把密钥发到别处
    log.warn('ALERT_WECOM_WEBHOOK 不是企业微信机器人地址，已跳过发送');
    return false;
  }
  try {
    const res = await http_().post(url, toMarkdown(title, detail));
    if (res.data?.errcode !== 0) {
      log.warn({ errcode: res.data?.errcode }, 'wecom alert rejected');
      return false;
    }
    return true;
  } catch (e: any) {
    log.warn({ err: e?.message || e }, 'wecom alert failed (ignored)');
    return false;
  }
}
