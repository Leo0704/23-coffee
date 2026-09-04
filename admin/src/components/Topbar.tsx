import { Link, useLocation } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

const TITLES: [RegExp, string][] = [
  [/^\/dashboard/, '看板'],
  [/^\/shop/, '店铺设置'],
  [/^\/products\/new/, '新增产品'],
  [/^\/products/, '产品管理'],
  [/^\/orders\/\d+/, '订单详情'],
  [/^\/orders/, '订单管理'],
  [/^\/stocks/, '库存管理'],
  [/^\/capacity/, '产能与关单'],
  [/^\/coupons/, '优惠券管理'],
  [/^\/categories/, '分类管理'],
  [/^\/notify/, '通知管理'],
  [/^\/users/, '用户与会员'],
  [/^\/stats/, '统计'],
];

const Topbar = () => {
  const { pathname } = useLocation();
  const title = TITLES.find(([re]) => re.test(pathname))?.[1] || '';
  const now = new Date();
  const dateStr = `${now.getMonth() + 1}月${now.getDate()}日 周${'日一二三四五六'[now.getDay()]}`;
  return (
    <div className="topbar">
      <div className="breadcrumb">
        <Link to="/dashboard">首页</Link>
        <ChevronRight size={14} className="crumb-sep" />
        <span>{title}</span>
      </div>
      <span className="topbar-date">{dateStr}</span>
    </div>
  );
};

export default Topbar;
