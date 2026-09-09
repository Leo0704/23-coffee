import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { CakeSlice, CalendarClock, Gift, HandCoins, LayoutDashboard, LogOut, Megaphone, Package, ShoppingBag, ShoppingCart, Store, User, Users as UsersIcon, Boxes } from 'lucide-react';
import { auth } from '../store/auth';

// 侧边栏分组：按“开店一天怎么用”排——每天高频的放最上，
// “卖什么+还剩多少”一组，复盘的靠后，几乎不用且危险的（紧急关单）沉到最底防手滑。
// extraActive：会员玩法收口后，四张玩法卡指向的原子页也高亮「会员营销」，让店主知道自己在哪个门里。
type NavItem = { to: string; label: string; icon: any; extraActive?: string[] };
const GROUPS: { title: string; items: NavItem[] }[] = [
  {
    title: '经营',
    items: [
      { to: '/dashboard', label: '看板', icon: LayoutDashboard },
      { to: '/cashier', label: '收银台', icon: ShoppingCart },
    ],
  },
  {
    title: '订单',
    items: [
      { to: '/orders', label: '订单管理', icon: ShoppingBag },
      { to: '/refunds', label: '退款登记', icon: HandCoins },
    ],
  },
  {
    title: '商品与库存',
    items: [
      { to: '/products', label: '商品管理', icon: CakeSlice },
      { to: '/stocks', label: '库存管理', icon: Package },
      { to: '/materials', label: '耗材管理', icon: Boxes },
    ],
  },
  {
    title: '营销',
    items: [
      // 会员玩法收口成一个门：自动福利规则 + 四张玩法入口卡都在会员营销页
      { to: '/member-benefits', label: '会员营销', icon: Gift, extraActive: ['/coupons', '/recharge', '/redeem', '/lottery'] },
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
      { to: '/capacity', label: '紧急关单', icon: CalendarClock },
    ],
  },
];

const Sidebar = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const nav = useNavigate();
  const loc = useLocation();
  const logout = () => {
    auth.clear();
    nav('/login');
    window.location.reload();
  };
  return (
    <>
      {open && <div className="sidebar-mask" onClick={onClose} />}
      <div className={'sidebar' + (open ? ' is-open' : '')}>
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
                <NavLink
                  key={it.to}
                  to={it.to}
                  onClick={onClose}
                  className={({ isActive }) => {
                    const active = it.extraActive
                      ? loc.pathname === it.to || it.extraActive.includes(loc.pathname)
                      : isActive;
                    return 'nav-item' + (active ? ' active' : '');
                  }}
                >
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
    </>
  );
};

export default Sidebar;
