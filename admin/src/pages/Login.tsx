import { useState } from 'react';
import { CakeSlice, Lock, User } from 'lucide-react';
import { adminApi } from '../api';
import { auth } from '../store/auth';
import { useToast } from '../components/Toast';

const REMEMBER_KEY = 'adminLogin';

function loadRemembered(): { username: string; password: string } | null {
  // 记住账号与密码（仅限店主自己的设备使用；若有他人可接触本机浏览器，请勿勾选）
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || typeof o.username !== 'string') return null;
    return { username: o.username, password: typeof o.password === 'string' ? o.password : '' };
  } catch {
    return null;
  }
}

const Login = () => {
  const saved = loadRemembered();
  const { flash, node: toast } = useToast();
  const [username, setUsername] = useState(saved?.username || '');
  const [password, setPassword] = useState(saved?.password || '');
  const [remember, setRemember] = useState(true);

  const submit = async (e: any) => {
    e.preventDefault();
    try {
      const data: any = await adminApi.login(username, password);
      auth.setToken(data.token);
      if (remember) {
        // 记住账号与密码：下次打开自动填好，点登录即可（个人设备上便捷；公用设备请勿勾选）
        localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username, password }));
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
          记住账号和密码（仅本机）
        </label>
        <button type="submit">登录</button>
      </form>
      {toast}
    </div>
  );
};

export default Login;
