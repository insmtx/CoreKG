import { Navigate, NavLink, Outlet, type RouteObject } from "react-router-dom";
import {
  ControlOutlined,
  DatabaseOutlined,
  HomeOutlined,
  LoginOutlined,
  SettingOutlined,
  ShareAltOutlined,
} from "@ant-design/icons";
import { PimcoreShell, PimcoreSidebar, PimcoreTopbar } from "@/components/PimcoreShell";
import "@/components/PimcoreShell/style.css";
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
    <PimcoreShell
      className="admin-shell"
      sidebar={
        <PimcoreSidebar
          ariaLabel="后台导航"
          header={
            <NavLink to="/admin" className="sidebar-brand">
              <span className="brand-mark" aria-hidden="true">
                K
              </span>
              <span>
                <span className="brand-name">CoreKG</span>
                <span className="brand-subtitle">管理后台</span>
              </span>
            </NavLink>
          }
          sections={[
            {
              id: "admin",
              items: [
                {
                  key: "overview",
                  label: "系统概览",
                  icon: <HomeOutlined />,
                  to: "/admin",
                  end: true,
                },
                {
                  key: "login-settings",
                  label: "登录配置",
                  icon: <SettingOutlined />,
                  to: "/admin/login-settings",
                },
                {
                  key: "jwt-settings",
                  label: "JWT 配置",
                  icon: <ControlOutlined />,
                  to: "/admin/jwt-settings",
                },
                {
                  key: "integrations",
                  label: "集成配置",
                  icon: <ShareAltOutlined />,
                  to: "/admin/integrations",
                },
                {
                  key: "models",
                  label: "模型管理",
                  icon: <DatabaseOutlined />,
                  to: "/admin/models",
                },
              ],
            },
          ]}
          footer={
            <NavLink to="/login" className="pimcore-nav-item">
              <span className="pimcore-nav-item-icon" aria-hidden>
                <LoginOutlined />
              </span>
              <span className="pimcore-nav-item-label">登录页</span>
            </NavLink>
          }
        />
      }
      topbar={
        <PimcoreTopbar
          left={
            <div>
              <h1 className="topbar-title">管理后台</h1>
              <p className="topbar-hint">系统初始化后，配置可随时调整</p>
            </div>
          }
        />
      }
    >
      <Outlet />
    </PimcoreShell>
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
