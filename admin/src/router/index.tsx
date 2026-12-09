import { Link, Navigate, Route, Routes } from 'react-router-dom';
import Capacity from '../pages/Capacity';
import DineCodes from '../pages/DineCodes';
import Cashier from '../pages/Cashier';
import Dashboard from '../pages/Dashboard';
import NotifyManage from '../pages/NotifyManage';
import Users from '../pages/Users';
import OrderDetail from '../pages/OrderDetail';
import Orders from '../pages/Orders';
import Preorders from '../pages/Preorders';
import ProductForm from '../pages/ProductForm';
import Products from '../pages/Products';
import Shop from '../pages/Shop';
import Stocks from '../pages/Stocks';
import Materials from '../pages/Materials';
import MemberBenefits from '../pages/MemberBenefits';
import Recharge from '../pages/Recharge';
import Lottery from '../pages/Lottery';

// 手输错地址 / 旧书签：给一个能回去的页面，别白屏
const NotFound = () => (
  <div className="card">
    <div className="empty-state">
      页面不存在，可能是地址输错了。
      <Link className="btn btn-sm ml-2" to="/dashboard">回工作台</Link>
    </div>
  </div>
);

const AppRoutes = () => (
  <Routes>
    <Route path="/" element={<Navigate to="/dashboard" />} />
    <Route path="/dashboard" element={<Dashboard />} />
    <Route path="/shop" element={<Shop />} />
    <Route path="/products" element={<Products />} />
    <Route path="/products/new" element={<ProductForm />} />
    <Route path="/products/:id/edit" element={<ProductForm />} />
    <Route path="/stocks" element={<Stocks />} />
    <Route path="/materials" element={<Materials />} />
    <Route path="/orders" element={<Orders />} />
    <Route path="/preorders" element={<Preorders />} />
    <Route path="/cashier" element={<Cashier />} />
    <Route path="/orders/:id" element={<OrderDetail />} />
    <Route path="/capacity" element={<Capacity />} />
    <Route path="/dine-codes" element={<DineCodes />} />
    <Route path="/notify" element={<NotifyManage />} />
    <Route path="/member-benefits" element={<MemberBenefits />} />
    <Route path="/recharge" element={<Recharge />} />
    <Route path="/lottery" element={<Lottery />} />
    <Route path="/users" element={<Users />} />
    <Route path="/stats" element={<Navigate to="/dashboard" replace />} />
    <Route path="*" element={<NotFound />} />
  </Routes>
);

export default AppRoutes;
