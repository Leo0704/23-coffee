import { NavLink, useNavigate } from 'react-router-dom';
import { BarChart3, CakeSlice, CalendarClock, Gift, LayoutDashboard, LogOut, Megaphone, Package, ShoppingBag, ShoppingCart, Store, Ticket, User, Users as UsersIcon , Boxes } from 'lucide-react';
import { auth } from '../store/auth';

const GROUPS = [
  {
    title: '总览',
    items: [
      { to: '/dashboard', label: '看板', icon: LayoutDashboard },
      { to: '/stats', label: '统计', icon: BarChart3 },
    ],
  },
  {
    title: '经营',
    items: [
      { to: '/orders', label: '订单管理', icon: ShoppingBag },
      { to: '/cashier', label: '收银台', icon: ShoppingCart },
      { to: '/stocks', label: '库存管理', icon: Package },
      { to: '/materials', label: '耗材管理', icon: Boxes },
      { to: '/capacity', label: '紧急关单', icon: CalendarClock },
    ],
  },
  {
    title: '内容',
    items: [
      { to: '/products', label: '商品管理', icon: CakeSlice },
    ],
  },
  {
    title: '营销',
    items: [
      { to: '/coupons', label: '优惠券管理', icon: Ticket },
      { to: '/lottery', label: '抽奖设置', icon: Gift },
      { to: '/notify', label: '通知管理', icon: Megaphone },
    ],
  },
  {
    title: '客户',
    items: [
      { to: '/users', label: '用户与会员', icon: UsersIcon },
    ],
  },
  {
    title: '设置',
    items: [
      { to: '/shop', label: '店铺设置', icon: Store },
    ],
  },
];

const Sidebar = () => {
  const nav = useNavigate();
  const logout = () => {
    auth.clear();
    nav('/login');
    window.location.reload();
  };
  return (
    <div className="sidebar">
      <div className="logo">
        <span className="logo-icon"><CakeSlice size={20} /></span>
        <span>23COFFEE</span>
      </div>
      <nav className="nav">
        {GROUPS.map((g) => (
          <div key={g.title} className="nav-group">
            <div className="nav-group-title">{g.title}</div>
            {g.items.map((it) => {
              const Icon = it.icon;
              return (
                <NavLink key={it.to} to={it.to} className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')}>
                  <Icon size={17} className="nav-icon" />
                  <span>{it.label}</span>
                </NavLink>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="sidebar-foot">
        <div className="user-card">
          <span className="avatar"><User size={15} /></span>
          <div className="user-meta">
            <div className="user-name">admin</div>
            <div className="user-role">管理员</div>
          </div>
        </div>
        <button className="btn btn-ghost btn-sm logout-btn" onClick={logout}>
          <LogOut size={14} />
          退出登录
        </button>
      </div>
    </div>
  );
};

export default Sidebar;
