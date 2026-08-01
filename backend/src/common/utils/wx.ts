import axios from 'axios';

const APPID = process.env.WX_APPID || '';
const SECRET = process.env.WX_SECRET || '';

export async function code2Session(code: string): Promise<{ openid: string; unionid?: string; session_key: string }> {
  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${APPID}&secret=${SECRET}&js_code=${code}&grant_type=authorization_code`;
  const { data } = await axios.get(url);
  if (data.errcode) {
    throw new Error(`wx jscode2session errcode=${data.errcode} errmsg=${data.errmsg}`);
  }
  return { openid: data.openid, unionid: data.unionid, session_key: data.session_key };
}

export async function getWxAccessToken(): Promise<string> {
  const url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${APPID}&secret=${SECRET}`;
  const { data } = await axios.get(url);
  if (data.errcode) throw new Error(`wx access_token errcode=${data.errcode}`);
  return data.access_token as string;
}