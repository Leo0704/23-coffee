import { Navigate, Route, Routes } from 'react-router-dom';
import Capacity from '../pages/Capacity';
import Coupons from '../pages/Coupons';
import Customize from '../pages/Customize';
import Dashboard from '../pages/Dashboard';
import Lottery from '../pages/Lottery';
import NotifyManage from '../pages/NotifyManage';
import OrderDetail from '../pages/OrderDetail';
import Orders from '../pages/Orders';
import ProductForm from '../pages/ProductForm';
import Products from '../pages/Products';
import Shop from '../pages/Shop';
import Stats from '../pages/Stats';
import WorkForm from '../pages/WorkForm';
import Works from '../pages/Works';

const AppRoutes = () => (
  <Routes>
    <Route path="/" element={<Navigate to="/dashboard" />} />
    <Route path="/dashboard" element={<Dashboard />} />
    <Route path="/shop" element={<Shop />} />
    <Route path="/products" element={<Products />} />
    <Route path="/products/new" element={<ProductForm />} />
    <Route path="/products/:id/edit" element={<ProductForm />} />
    <Route path="/works" element={<Works />} />
    <Route path="/works/new" element={<WorkForm />} />
    <Route path="/works/:id/edit" element={<WorkForm />} />
    <Route path="/orders" element={<Orders />} />
    <Route path="/orders/:id" element={<OrderDetail />} />
    <Route path="/capacity" element={<Capacity />} />
    <Route path="/customize" element={<Customize />} />
    <Route path="/coupons" element={<Coupons />} />
    <Route path="/lottery" element={<Lottery />} />
    <Route path="/notify" element={<NotifyManage />} />
    <Route path="/stats" element={<Stats />} />
  </Routes>
);

export default AppRoutes;
