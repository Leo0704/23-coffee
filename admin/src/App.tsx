import AppRoutes from './router';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import Login from './pages/Login';
import { auth } from './store/auth';

export default function App() {
  const token = auth.getToken();
  if (!token) return <Login />;
  return (
    <div className="app">
      <Sidebar />
      <div className="main-wrap">
        <Topbar />
        <div className="main">
          <AppRoutes />
        </div>
      </div>
    </div>
  );
}
