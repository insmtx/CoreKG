import { Navigate, NavLink, Outlet, createBrowserRouter } from "react-router-dom";
import { BootstrapPage } from "./pages/BootstrapPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { JwtSettingsPage } from "./pages/JwtSettingsPage";
import { LoginPage } from "./pages/LoginPage";
import { LoginSettingsPage } from "./pages/LoginSettingsPage";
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
          <NavLink to="/login">登录页</NavLink>
        </nav>
      </header>
      <section className="panel">
        <Outlet />
      </section>
    </main>
  );
}

export const router = createBrowserRouter([
  { path: "/", element: <Navigate to="/admin/login-settings" replace /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/bootstrap", element: <BootstrapPage /> },
  {
    path: "/admin",
    element: <AdminLayout />,
    children: [
      { index: true, element: <Navigate to="/admin/login-settings" replace /> },
      { path: "login-settings", element: <LoginSettingsPage /> },
      { path: "jwt-settings", element: <JwtSettingsPage /> },
      { path: "integrations", element: <IntegrationsPage /> },
    ],
  },
]);
