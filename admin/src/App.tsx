import { useState } from 'react';
import AppRoutes from './router';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import Login from './pages/Login';
import { auth } from './store/auth';

export default function App() {
  const token = auth.getToken();
  // 窄屏/竖屏时侧边栏折叠为抽屉，由顶栏汉堡按钮开关
  const [navOpen, setNavOpen] = useState(false);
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
    </div>
  );
}
