import { Link, Navigate, NavLink, Outlet, type RouteObject } from "react-router-dom";
import "./style.css";
import { BootstrapPage } from "./pages/BootstrapPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { JwtSettingsPage } from "./pages/JwtSettingsPage";
import { LoginSettingsPage } from "./pages/LoginSettingsPage";
import { ModelsPage } from "./pages/ModelsPage";
import { getToken } from "./api";

function AdminLayout() {
  if (getToken() === null) {
    return <Navigate to="/login" replace />;
  }
  return (
    <main className="shell">
      <aside className="sidebar">
        <Link to="/admin" className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true">
            K
          </span>
          <span>
            <span className="brand-name">CoreKG</span>
            <span className="brand-subtitle">管理后台</span>
          </span>
        </Link>
        <nav aria-label="后台导航" className="sidebar-nav">
          <NavLink to="/admin" end>
            系统概览
          </NavLink>
          <NavLink to="/admin/login-settings">登录配置</NavLink>
          <NavLink to="/admin/jwt-settings">JWT 配置</NavLink>
          <NavLink to="/admin/integrations">集成配置</NavLink>
          <NavLink to="/admin/models">模型管理</NavLink>
        </nav>
        <div className="sidebar-footer">
          <NavLink to="/login">登录页</NavLink>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <h1 className="topbar-title">管理后台</h1>
          <p className="topbar-hint">系统初始化后，配置可随时调整</p>
        </header>
        <section className="content">
          <Outlet />
        </section>
      </div>
    </main>
  );
}

function AdminHome() {
  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <h2>系统已就绪</h2>
          <p className="v3-page-subtitle">
            登录配置、JWT、集成等可随时在左侧菜单调整，不需要初始化时一次填完。
          </p>
        </div>
      </div>
    </div>
  );
}

export const adminRoutes: RouteObject[] = [
  {
    path: "admin",
    element: <AdminLayout />,
    children: [
      { index: true, element: <AdminHome /> },
      { path: "login-settings", element: <LoginSettingsPage /> },
      { path: "jwt-settings", element: <JwtSettingsPage /> },
      { path: "integrations", element: <IntegrationsPage /> },
      { path: "models", element: <ModelsPage /> },
    ],
  },
  { path: "bootstrap", element: <BootstrapPage /> },
];
