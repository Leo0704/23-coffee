import axios from 'axios';

const APPID = process.env.WX_APPID || '';
const SECRET = process.env.WX_SECRET || '';
// 微信侧外呼必须设超时：axios 默认 timeout=0（永不超时）。微信变慢或链路丢包时，
// 登录/发订阅消息/换手机号会一直挂着不回收——请求与 socket 堆积、notify 队列的 job
// 卡到 BullMQ 锁过期才被重跑（同一订阅消息会重复推送）。与 alert.ts 同口径。
const WX_TIMEOUT_MS = 5000;

export async function code2Session(code: string): Promise<{ openid: string; unionid?: string; session_key: string }> {
  // code 由客户端传入：不编码时含 & 的输入能污染微信侧查询参数（host 不变、只影响自有登录请求，危害低但零成本堵上）
  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(APPID)}&secret=${encodeURIComponent(SECRET)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  const { data } = await axios.get(url, { timeout: WX_TIMEOUT_MS });
  if (data.errcode) {
    throw new Error(`wx jscode2session errcode=${data.errcode} errmsg=${data.errmsg}`);
  }
  return { openid: data.openid, unionid: data.unionid, session_key: data.session_key };
}

let accessTokenCache: { token: string; exp: number } = { token: '', exp: 0 };

export async function getWxAccessToken(): Promise<string> {
  if (accessTokenCache.token && accessTokenCache.exp > Date.now() + 60_000) {
    return accessTokenCache.token;
  }
  const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(APPID)}&secret=${encodeURIComponent(SECRET)}`;
  const { data } = await axios.get(url, { timeout: WX_TIMEOUT_MS });
  if (data.errcode) throw new Error(`wx access_token errcode=${data.errcode}`);
  accessTokenCache = { token: data.access_token as string, exp: Date.now() + 7000_000 };
  return accessTokenCache.token;
}

export async function sendSubscribeMessage(payload: {
  openid: string;
  templateId: string;
  page?: string;
  data: Record<string, { value: string }>;
}): Promise<void> {
  if (!payload.templateId || !payload.openid) return;
  const token = await getWxAccessToken();
  const { data } = await axios.post(
    `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(token)}`,
    {
      touser: payload.openid,
      template_id: payload.templateId,
      page: payload.page || 'pages/order/list',
      data: payload.data,
      miniprogram_state: process.env.NODE_ENV === 'production' ? 'formal' : 'developer',
    },
    { timeout: WX_TIMEOUT_MS },
  );
  if (data.errcode && data.errcode !== 0) {
    // 43101=用户未授权，属正常；其它打日志
    if (data.errcode !== 43101) {
      throw new Error(`wx subscribe send errcode=${data.errcode} errmsg=${data.errmsg}`);
    }
  }
}

// 手机号快速验证（新协议）：前端 getPhoneNumber 拿到 code，服务端换手机号
// 旧版 encryptedData+iv 解密方案 2023 年后已废弃，不再支持
export async function getPhoneNumberByCode(code: string): Promise<string> {
  const token = await getWxAccessToken();
  const { data } = await axios.post(
    `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(token)}`,
    { code },
    { timeout: WX_TIMEOUT_MS },
  );
  if (data.errcode) {
    throw new Error(`wx getuserphonenumber errcode=${data.errcode} errmsg=${data.errmsg}`);
  }
  return (data.phone_info?.purePhoneNumber || data.phone_info?.phoneNumber || '') as string;
}
/**
 * 生成「不限制的小程序码」（微信 getwxacodeunlimit）。
 *
 * 桌码就是用它做的：每张桌一个永久有效的码，扫了直接进小程序对应页面。
 * 三个必须知道的微信侧约束（踩过才知道）：
 *  1) 返回值不是 JSON——**成功时直接是图片二进制**，失败时才是 JSON。
 *     所以不能按 `data.errcode` 判断（图片里当然没有 errcode 字段），要先看 Content-Type。
 *     直接 data.errcode 判断的写法会让「生成成功」被当成「失败」，或者把 PNG 当 JSON 解析后报个莫名其妙的错。
 *  2) 页面路径只能通过 `scene` 传参，`page` 里不许带 `?a=1`（带了会报错）。
 *     scene 上限 32 个可见字符，只允许数字/字母和 !#$&'()*+,/:;=?@-._~。
 *  3) `check_path`：默认 true 会校验页面已发布——小程序没上线时生成必然失败。
 *     这里设 false，让店主在正式发布前也能先把桌码印出来。
 */
export async function getUnlimitedQrCode(opts: {
  scene: string;
  page?: string;
  width?: number;
}): Promise<Buffer> {
  const token = await getWxAccessToken();
  const res = await axios.post(
    `https://api.weixin.qq.com/wxa/getwxacodeunlimit?access_token=${encodeURIComponent(token)}`,
    {
      scene: opts.scene,
      ...(opts.page ? { page: opts.page } : {}),
      width: opts.width || 430,
      check_path: false, // 小程序未发布时也能生成（上线前后都能印桌码）
      env_version: 'release',
    },
    { timeout: WX_TIMEOUT_MS * 2, responseType: 'arraybuffer' },
  );
  const buf = Buffer.from(res.data);
  const ctype = String(res.headers?.['content-type'] || '');
  // 成功 = 图片；失败 = JSON（错误信息藏在 body 里，必须原样抛出来，否则只能看到「不是图片」）
  if (ctype.includes('application/json') || ctype.includes('text/plain')) {
    let detail = buf.toString('utf8').slice(0, 300);
    try {
      const j = JSON.parse(detail);
      detail = `errcode=${j.errcode} errmsg=${j.errmsg}`;
    } catch (e) { /* 非 JSON 就原样带上，至少能看到微信返回了什么 */ }
    throw new Error(`wx getwxacodeunlimit 失败: ${detail}`);
  }
  if (!buf.length) throw new Error('wx getwxacodeunlimit 返回空图片');
  return buf;
}
