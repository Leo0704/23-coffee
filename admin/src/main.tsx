import React from 'react';
import ReactDOM from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import App from './App';
import './styles.css';

// 用 data router（而不是 BrowserRouter）：表单的 useBlocker 未保存拦截依赖它的上下文。
// `path: '*'` 把所有路径交给 App 内部的 <Routes> 继续匹配。
const router = createBrowserRouter([{ path: '*', element: <App /> }]);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
