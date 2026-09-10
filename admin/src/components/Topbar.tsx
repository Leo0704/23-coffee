import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, Menu } from 'lucide-react';
import { adminApi } from '../api';

type Crumb = { test: RegExp; title: string; parent?: { to: string; title: string } };

const ROUTES: Crumb[] = [
  { test: /^\/dashboard/, title: '看板' },
  { test: /^\/shop/, title: '店铺设置' },
  { test: /^\/products\/new/, title: '新增产品', parent: { to: '/products', title: '商品管理' } },
  { test: /^\/products\/\d+\/edit/, title: '编辑产品', parent: { to: '/products', title: '商品管理' } },
  { test: /^\/products/, title: '商品管理' },
  { test: /^\/orders\/\d+/, title: '订单详情', parent: { to: '/orders', title: '订单管理' } },
  { test: /^\/orders/, title: '订单管理' },
  { test: /^\/cashier/, title: '收银台' },
  { test: /^\/stocks/, title: '库存管理' },
  { test: /^\/materials/, title: '耗材管理' },
  { test: /^\/refunds/, title: '退款登记' },
  { test: /^\/capacity/, title: '紧急关单' },
  { test: /^\/notify/, title: '通知管理' },
  { test: /^\/users/, title: '用户与会员' },
  { test: /^\/member-benefits/, title: '会员营销' },
  { test: /^\/coupons/, title: '优惠券管理', parent: { to: '/member-benefits', title: '会员营销' } },
  { test: /^\/recharge/, title: '充值管理', parent: { to: '/member-benefits', title: '会员营销' } },
  { test: /^\/redeem/, title: '积分商城', parent: { to: '/member-benefits', title: '会员营销' } },
  { test: /^\/lottery/, title: '抽奖设置', parent: { to: '/member-benefits', title: '会员营销' } },
];

const Topbar = ({ onMenu }: { onMenu: () => void }) => {
  const { pathname } = useLocation();
  const crumb = ROUTES.find((r) => r.test.test(pathname));
  const now = new Date();
  const dateStr = `${now.getMonth() + 1}月${now.getDate()}日 周${'日一二三四五六'[now.getDay()]}`;
  const [preorderN, setPreorderN] = useState(0);

  useEffect(() => {
    const load = () => {
      adminApi.alerts().then((d: any) => setPreorderN(d?.count || 0)).catch(() => {});
    };
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [pathname]);

  return (
    <div className="topbar">
      <div className="breadcrumb">
        <button type="button" className="sidebar-hamburger icon-btn" onClick={onMenu} aria-label="打开菜单">
          <Menu size={20} />
        </button>
        <Link to="/dashboard">首页</Link>
        {crumb?.parent && (
          <>
            <ChevronRight size={14} className="crumb-sep" />
            <Link to={crumb.parent.to}>{crumb.parent.title}</Link>
          </>
        )}
        {crumb && (
          <>
            <ChevronRight size={14} className="crumb-sep" />
            <span>{crumb.title}</span>
          </>
        )}
      </div>
      <div className="topbar-right">
        {preorderN > 0 && (
          <Link to="/orders?status=2" className="topbar-alert">
            {preorderN} 笔预约单已付款，还没点完成
          </Link>
        )}
        <span className="topbar-date">{dateStr}</span>
      </div>
    </div>
  );
};

export default Topbar;
