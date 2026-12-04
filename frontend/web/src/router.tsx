import { Navigate, NavLink, Outlet, createBrowserRouter } from "react-router-dom";
import { BootstrapPage } from "./pages/BootstrapPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { JwtSettingsPage } from "./pages/JwtSettingsPage";
import { LoginPage } from "./pages/LoginPage";
import { LoginSettingsPage } from "./pages/LoginSettingsPage";
import { ModelsPage } from "./pages/ModelsPage";
import { getToken } from "./api";

function AdminLayout() {
  if (getToken() === null) {
    return <Navigate to="/login" replace />;
  }
  return (
    <main>
      <header className="topbar">
        <strong>CoreKG</strong>
        <nav>
          <NavLink to="/admin/login-settings">登录配置</NavLink>
          <NavLink to="/admin/jwt-settings">JWT</NavLink>
          <NavLink to="/admin/integrations">集成</NavLink>
          <NavLink to="/admin/models">模型</NavLink>
          <NavLink to="/login">登录页</NavLink>
        </nav>
      </header>
      <section className="panel">
        <Outlet />
      </section>
    </main>
  );
}

function AdminHome() {
  return (
    <div>
      <h1>系统已就绪</h1>
      <p>登录配置、JWT、集成等可随时在上方菜单调整，不需要初始化时一次填完。</p>
    </div>
  );
}

export const router = createBrowserRouter([
  { path: "/", element: <Navigate to="/admin" replace /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/bootstrap", element: <BootstrapPage /> },
  {
    path: "/admin",
    element: <AdminLayout />,
    children: [
      { index: true, element: <AdminHome /> },
      { path: "login-settings", element: <LoginSettingsPage /> },
      { path: "jwt-settings", element: <JwtSettingsPage /> },
      { path: "integrations", element: <IntegrationsPage /> },
      { path: "models", element: <ModelsPage /> },
    ],
  },
]);
