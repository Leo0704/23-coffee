import { useState } from 'react';
import { CakeSlice, Lock, User } from 'lucide-react';
import { adminApi } from '../api';
import { auth } from '../store/auth';
import { useToast } from '../components/Toast';

const REMEMBER_KEY = 'adminLogin';

function loadRemembered(): { username: string } | null {
  // 只记账号，绝不记密码。
  // 旧版把明文密码写进 localStorage（不是 token、是原始密码），店里任何人打开 F12 就能看到；
  // 且密码是长期凭证（token 30 天会过期，密码不会）——等于把最该短的钥匙挂在了最公开的地方。
  // 想“免登录”本来就已经有了：auth.setToken 的 30 天会话，不靠存密码。
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || typeof o.username !== 'string') return null;
    // 平滑迁移：老版本存过 {username, password} 的，读到就顺手把 password 抹掉
    if ('password' in o) localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: o.username }));
    return { username: o.username };
  } catch {
    return null;
  }
}

const Login = () => {
  const saved = loadRemembered();
  const { flash, node: toast } = useToast();
  const [username, setUsername] = useState(saved?.username || '');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);

  const submit = async (e: any) => {
    e.preventDefault();
    try {
      const data: any = await adminApi.login(username, password);
      auth.setToken(data.token);
      if (remember) {
        // 只存账号：下次打开账号已填好，密码要自己输（或靠上面的 30 天会话直接免登录进来）
        localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username }));
      } else {
        localStorage.removeItem(REMEMBER_KEY);
      }
      // 整页跳转：App 顶层每次渲染只读一次 token，必须刷新才能进入后台
      // 会话失效被拦回登录页时带回 redirect 参数，重登后回原页面
      const redirect = new URLSearchParams(window.location.search).get('redirect');
      window.location.href =
        redirect && redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/dashboard';
    } catch (e: any) {
      // 透出后端信息（如「密码错误次数过多，请 N 分钟后再试」锁定期提示）
      flash(e?.message || '登录失败，请稍后再试');
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <div className="login-logo"><CakeSlice size={26} /></div>
          <h1>23COFFEE</h1>
          <p>经营后台</p>
        </div>
        <div className="login-field">
          <User size={16} />
          <input
            name="username"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="账号"
          />
        </div>
        <div className="login-field">
          <Lock size={16} />
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="密码"
          />
        </div>
        <label className="login-remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          记住账号（不保存密码）
        </label>
        <button type="submit">登录</button>
      </form>
      {toast}
    </div>
  );
};

export default Login;
