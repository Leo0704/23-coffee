import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CakeSlice, Lock, User } from 'lucide-react';
import { adminApi } from '../api';
import { auth } from '../store/auth';

const Login = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const nav = useNavigate();

  const submit = async (e: any) => {
    e.preventDefault();
    try {
      const data: any = await adminApi.login(username, password);
      auth.setToken(data.token);
      nav('/dashboard');
    } catch {
      alert('登录失败');
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <div className="login-logo"><CakeSlice size={26} /></div>
          <h1>我的私房烘焙</h1>
          <p>经营后台</p>
        </div>
        <div className="login-field">
          <User size={16} />
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="账号" />
        </div>
        <div className="login-field">
          <Lock size={16} />
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="密码" />
        </div>
        <button type="submit">登录</button>
      </form>
    </div>
  );
};

export default Login;
