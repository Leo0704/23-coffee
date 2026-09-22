import axios from 'axios';

const APPID = process.env.WX_APPID || '';
const SECRET = process.env.WX_SECRET || '';
// 微信侧外呼必须设超时：axios 默认 timeout=0（永不超时）。微信变慢或链路丢包时，
// 登录/发订阅消息/换手机号会一直挂着不回收——请求与 socket 堆积、notify 队列的 job
// 卡到 BullMQ 锁过期才被重跑（同一订阅消息会重复推送）。与 alert.ts 同口径。
const WX_TIMEOUT_MS = 5000;

export async function code2Session(code: string): Promise<{ openid: string; unionid?: string; session_key: string }> {
  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${APPID}&secret=${SECRET}&js_code=${code}&grant_type=authorization_code`;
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
  const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${APPID}&secret=${SECRET}`;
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
    `https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${token}`,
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
    `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${token}`,
    { code },
    { timeout: WX_TIMEOUT_MS },
  );
  if (data.errcode) {
    throw new Error(`wx getuserphonenumber errcode=${data.errcode} errmsg=${data.errmsg}`);
  }
  return (data.phone_info?.purePhoneNumber || data.phone_info?.phoneNumber || '') as string;
}