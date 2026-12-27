import { Navigate, NavLink, Outlet, type RouteObject } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ApartmentOutlined,
  AuditOutlined,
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
import { AuditPage } from "./pages/AuditPage";
import { BootstrapPage } from "./pages/BootstrapPage";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { JwtSettingsPage } from "./pages/JwtSettingsPage";
import { LoginSettingsPage } from "./pages/LoginSettingsPage";
import { ModelsPage } from "./pages/ModelsPage";
import { OntologyDetailPage } from "./pages/OntologyDetailPage";
import { OntologyManagementPage } from "./pages/OntologyManagementPage";
import { getToken } from "./api";

function AdminLayout() {
  const { t } = useTranslation("pages");
  if (getToken() === null) {
    return <Navigate to="/login" replace />;
  }
  return (
    <PimcoreShell
      className="admin-shell"
      sidebar={
        <PimcoreSidebar
          ariaLabel={t("v3.admin.shell.navLabel")}
          header={
            <NavLink to="/admin" className="sidebar-brand">
              <span className="brand-mark" aria-hidden="true">
                K
              </span>
              <span>
                <span className="brand-name">CoreKG</span>
                <span className="brand-subtitle">{t("v3.admin.shell.brandSubtitle")}</span>
              </span>
            </NavLink>
          }
          sections={[
            {
              id: "admin",
              items: [
                {
                  key: "overview",
                  label: t("v3.admin.shell.overview"),
                  icon: <HomeOutlined />,
                  to: "/admin",
                  end: true,
                },
                {
                  key: "login-settings",
                  label: t("v3.admin.shell.loginSettings"),
                  icon: <SettingOutlined />,
                  to: "/admin/login-settings",
                },
                {
                  key: "jwt-settings",
                  label: t("v3.admin.shell.jwtSettings"),
                  icon: <ControlOutlined />,
                  to: "/admin/jwt-settings",
                },
                {
                  key: "integrations",
                  label: t("v3.admin.shell.integrations"),
                  icon: <ShareAltOutlined />,
                  to: "/admin/integrations",
                },
                {
                  key: "models",
                  label: t("v3.admin.shell.models"),
                  icon: <DatabaseOutlined />,
                  to: "/admin/models",
                },
                {
                  key: "ontologies",
                  label: t("v3.admin.shell.ontologies"),
                  icon: <ApartmentOutlined />,
                  to: "/admin/ontologies",
                },
                {
                  key: "audit",
                  label: t("v3.admin.shell.audit"),
                  icon: <AuditOutlined />,
                  to: "/admin/audit",
                },
              ],
            },
          ]}
          footer={
            <NavLink to="/login" className="pimcore-nav-item">
              <span className="pimcore-nav-item-icon" aria-hidden>
                <LoginOutlined />
              </span>
              <span className="pimcore-nav-item-label">{t("v3.admin.shell.loginPage")}</span>
            </NavLink>
          }
        />
      }
      topbar={
        <PimcoreTopbar
          left={
            <div>
              <h1 className="topbar-title">{t("v3.admin.shell.topbarTitle")}</h1>
              <p className="topbar-hint">{t("v3.admin.shell.topbarHint")}</p>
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
  const { t } = useTranslation("pages");
  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <h2>{t("v3.admin.shell.homeTitle")}</h2>
          <p className="v3-page-subtitle">{t("v3.admin.shell.homeSubtitle")}</p>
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
      { path: "ontologies", element: <OntologyManagementPage /> },
      { path: "ontologies/:id", element: <OntologyDetailPage /> },
      { path: "audit", element: <AuditPage /> },
    ],
  },
  { path: "bootstrap", element: <BootstrapPage /> },
];
