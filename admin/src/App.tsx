import { useEffect, useState } from 'react';
import AppRoutes from './router';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import Login from './pages/Login';
import { useToast, setGlobalToast } from './components/Toast';
import { auth } from './store/auth';

export default function App() {
  const token = auth.getToken();
  // 窄屏/竖屏时侧边栏折叠为抽屉，由顶栏汉堡按钮开关
  const [navOpen, setNavOpen] = useState(false);
  // 把 toast 注册成全局：请求层遇到断网/5xx 时能直接提示（见 components/Toast.tsx）
  const { flash: globalFlash, node: globalToast } = useToast(3500);
  useEffect(() => {
    setGlobalToast(globalFlash);
    return () => setGlobalToast(null);
  }, [globalFlash]);
  if (!token) return <Login />;
  return (
    <div className="app">
      <Sidebar open={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-wrap">
        <Topbar onMenu={() => setNavOpen((v) => !v)} />
        <div className="main">
          <AppRoutes />
        </div>
      </div>
      {globalToast}
    </div>
  );
}
