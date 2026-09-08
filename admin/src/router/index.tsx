import { Navigate, Route, Routes } from 'react-router-dom';
import Capacity from '../pages/Capacity';
import Cashier from '../pages/Cashier';
import Coupons from '../pages/Coupons';
import MemberBenefits from '../pages/MemberBenefits';
import Dashboard from '../pages/Dashboard';
import Lottery from '../pages/Lottery';
import NotifyManage from '../pages/NotifyManage';
import Users from '../pages/Users';
import OrderDetail from '../pages/OrderDetail';
import Orders from '../pages/Orders';
import Refunds from '../pages/Refunds';
import ProductForm from '../pages/ProductForm';
import Products from '../pages/Products';
import Shop from '../pages/Shop';
import Stocks from '../pages/Stocks';
import Materials from '../pages/Materials';
import Recharge from '../pages/Recharge';
import Redeem from '../pages/Redeem';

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
    <Route path="/refunds" element={<Refunds />} />
    <Route path="/cashier" element={<Cashier />} />
    <Route path="/orders/:id" element={<OrderDetail />} />
    <Route path="/capacity" element={<Capacity />} />
    <Route path="/coupons" element={<Coupons />} />
    <Route path="/member-benefits" element={<MemberBenefits />} />
    <Route path="/lottery" element={<Lottery />} />
    <Route path="/recharge" element={<Recharge />} />
    <Route path="/redeem" element={<Redeem />} />
    <Route path="/notify" element={<NotifyManage />} />
    <Route path="/users" element={<Users />} />
    <Route path="/stats" element={<Navigate to="/dashboard" replace />} />
  </Routes>
);

export default AppRoutes;
