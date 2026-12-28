import { lazy, type ReactNode } from 'react'
import { Outlet, createBrowserRouter, type RouteObject } from 'react-router-dom'
import { adminRoutes } from '@/v3/router'
import { FeatureGate } from '@/v3/FeatureGate'
import type { FeatureKey } from '@/config/features'
import AppLayout from '@/pages/app/layout'
import {
  LegacyGraphRedirect,
  LegacyHomeRedirect,
  LegacyNamespacePathRedirect,
  LegacyNamespaceRedirect,
  LegacyProjectRedirect,
} from '@/v3/shell/LegacyRedirects'
import { LoginGlobalProvider } from '@/utils/useLoginGlobalData'
import { withSuspense } from '@/utils/withSuspense'
import AuthRouter from './AuthRouter'
import ErrorPage from './ErrorPage'

const Studios = withSuspense(lazy(() => import('@/pages/app/studios/index')))
const Announcement = withSuspense(
  lazy(() => import('@/pages/app/announcement')),
)
const Invite = withSuspense(lazy(() => import('@/pages/invite')))
const Callback = withSuspense(
  lazy(() => import('@/pages/other/callback/index')),
)
const Login = withSuspense(lazy(() => import('@/pages/other/login/index')))
const CLIAuth = withSuspense(lazy(() => import('@/pages/other/cli-authorize/index')))
const Register = withSuspense(
  lazy(() => import('@/pages/other/register/index')),
)
const Test = withSuspense(lazy(() => import('@/pages/other/test')))
const ProfileApiKey = withSuspense(
  lazy(() => import('@/pages/profile/api-key/index')),
)
const ProfileLayout = withSuspense(lazy(() => import('@/pages/profile/layout')))
const ChangeWx = withSuspense(
  lazy(() => import('@/pages/profile/my-info/components/ChangeWx')),
)
const ProfileMyInfo = withSuspense(
  lazy(() => import('@/pages/profile/my-info/index')),
)
const ProfilePurchase = withSuspense(
  lazy(() => import('@/pages/profile/purchase/index')),
)
const ProfileUsage = withSuspense(
  lazy(() => import('@/pages/profile/usage/index')),
)
const UserManagement = withSuspense(lazy(() => import('@/pages/settings')))
const SettingLayout = withSuspense(
  lazy(() => import('@/pages/settings/layout')),
)
const Version = withSuspense(lazy(() => import('@/pages/version')))
const ModelSettings = withSuspense(lazy(() => import('@/pages/settings/model')))
const OrganizationManagement = withSuspense(
  lazy(() => import('@/pages/organization')),
)
const PersonnelDirectory = withSuspense(lazy(() => import('@/pages/personnel')))
const OrderManagement = withSuspense(
  lazy(() => import('@/pages/settings/order-management')),
)
const MyLikes = withSuspense(lazy(() => import('@/pages/settings/MyLikes')))
const MyCollections = withSuspense(
  lazy(() => import('@/pages/settings/MyCollections')),
)

const NamespaceList = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceListPage,
    })),
  ),
)
const NamespaceLayout = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceLayout,
    })),
  ),
)
const NamespaceOverview = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceOverviewPage,
    })),
  ),
)
const NamespaceSources = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceSourcesPage,
    })),
  ),
)
const DocumentsPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/DocumentsPage').then((module) => ({
      default: module.DocumentsPage,
    })),
  ),
)
const SearchPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/SearchPage').then((module) => ({
      default: module.SearchPage,
    })),
  ),
)
const WorkflowsPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/WorkflowsPage').then((module) => ({
      default: module.WorkflowsPage,
    })),
  ),
)
const TagsPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/TagsPage').then((module) => ({
      default: module.TagsPage,
    })),
  ),
)
const LexiconPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/LexiconPage').then((module) => ({
      default: module.LexiconPage,
    })),
  ),
)
const GraphListPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphListPage').then((module) => ({
      default: module.GraphListPage,
    })),
  ),
)
const GraphDetailPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphDetailPage').then((module) => ({
      default: module.GraphDetailPage,
    })),
  ),
)
const GraphEditPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphEditPage').then((module) => ({
      default: module.GraphEditPage,
    })),
  ),
)
const SearchRelationshipPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/SearchRelationshipPage').then((module) => ({
      default: module.SearchRelationshipPage,
    })),
  ),
)
const ResolutionCenterPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/ResolutionCenterPage').then((module) => ({
      default: module.ResolutionCenterPage,
    })),
  ),
)
const ConflictCenterPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/ConflictCenterPage').then((module) => ({
      default: module.ConflictCenterPage,
    })),
  ),
)
const GraphOntologyPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphOntologyPage').then((module) => ({
      default: module.GraphOntologyPage,
    })),
  ),
)
const ExcelPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/ExcelPage').then((module) => ({
      default: module.ExcelPage,
    })),
  ),
)
const QaPage = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/QaPage').then((module) => ({
      default: module.QaPage,
    })),
  ),
)
const NamespaceCapabilities = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/CapabilitiesPage').then((module) => ({
      default: module.CapabilitiesPage,
    })),
  ),
)
const NamespaceDatabase = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/DatabaseConnectionsPage').then((module) => ({
      default: module.DatabaseConnectionsPage,
    })),
  ),
)
const NamespaceSettings = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceSettingsPage,
    })),
  ),
)
const NamespaceTasks = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/TasksPage').then((module) => ({
      default: module.TasksPage,
    })),
  ),
)
const NamespaceChunks = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/ChunkVerificationPage').then((module) => ({
      default: module.ChunkVerificationPage,
    })),
  ),
)
const NamespaceAcl = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/AclPage').then((module) => ({
      default: module.AclPage,
    })),
  ),
)

const Auth = withSuspense(lazy(() => import('@/pages/auth')))
const Global = withSuspense(lazy(() => import('@/pages/global')))

const AccountBindings = withSuspense(
  lazy(() => import('@/pages/settings/AccountBindings')),
)

const DotpenWeb = withSuspense(
  lazy(() => import('@/pages/other/dotpen-web/index')),
)

const Personnel = withSuspense(lazy(() => import('@/pages/personnel')))

const gated = (feature: FeatureKey, element: ReactNode) => (
  <FeatureGate feature={feature}>{element}</FeatureGate>
)

export const routeObjects: RouteObject[] = [
    // license页面需要登录
    {
      path: '/auth',
      element: gated(
        'license',
        <AuthRouter>
          <Auth />
        </AuthRouter>,
      ),
    },
    { path: '/global-pilot', element: gated('globalPilot', <Global />) },
    { path: '/login', element: <Login /> },
    { path: '/cli/authorize', element: <CLIAuth /> },
    { path: '/register', element: <Register /> },
    { path: '/callback', element: <Callback /> },
    { path: '/test', element: <Test /> },
    // 跨项目账号体系打通 - 从外部项目跳转入口
    { path: '/dotpen-web', element: <DotpenWeb /> },
    { path: '/changeWx', element: <ChangeWx /> },
    {
      path: '/',
      element: (
        <AuthRouter>
          <LoginGlobalProvider>
            <Outlet />
          </LoginGlobalProvider>
        </AuthRouter>
      ),
      errorElement: <ErrorPage />,
      children: [
        {
          path: '',
          element: <AppLayout />,
          errorElement: <ErrorPage />,
          children: [
            { index: true, element: <LegacyHomeRedirect /> },
            { path: 'global', element: <LegacyHomeRedirect /> },
            {
              path: 'search',
              element: <LegacyNamespacePathRedirect section="search" preserveQuery />,
            },
            {
              path: 'QA',
              element: <LegacyNamespacePathRedirect section="search" preserveQuery />,
            },
            { path: 'announcement/:id?', element: gated('announcement', <Announcement />) },
            {
              path: 'docs',
              element: <LegacyNamespaceRedirect section="docs" />,
            },
            {
              path: 'docs/*',
              element: <LegacyNamespaceRedirect section="docs" />,
            },
            { path: 'studios', element: gated('studios', <Studios />) },
            { path: 'namespaces', element: <NamespaceList /> },
            {
              path: 'namespaces/:id',
              element: <NamespaceLayout />,
              children: [
                { index: true, element: <NamespaceOverview /> },
                { path: 'overview', element: <NamespaceOverview /> },
                { path: 'sources', element: <NamespaceSources /> },
                { path: 'docs', element: <DocumentsPage /> },
                { path: 'search', element: <SearchPage /> },
                { path: 'workflows', element: <WorkflowsPage /> },
                { path: 'tags', element: <TagsPage /> },
                { path: 'lexicon', element: <LexiconPage /> },
                { path: 'graph', element: <GraphListPage /> },
                { path: 'graph/detail', element: <GraphDetailPage /> },
                { path: 'graph/edit', element: <GraphEditPage /> },
                {
                  path: 'graph/search-relationship',
                  element: <SearchRelationshipPage />,
                },
                { path: 'graph/resolutions', element: <ResolutionCenterPage /> },
                { path: 'graph/conflicts', element: <ConflictCenterPage /> },
                { path: 'graph/ontology', element: <GraphOntologyPage /> },
                { path: 'excel', element: <ExcelPage /> },
                { path: 'qa', element: <QaPage /> },
                { path: 'capabilities', element: <NamespaceCapabilities /> },
                { path: 'database', element: <NamespaceDatabase /> },
                { path: 'settings', element: <NamespaceSettings /> },
                { path: 'tasks', element: <NamespaceTasks /> },
                { path: 'chunks', element: <NamespaceChunks /> },
                { path: 'acl', element: <NamespaceAcl /> },
              ],
            },
            { path: 'graph', element: gated('graph', <LegacyGraphRedirect />) },
            { path: 'graph/*', element: gated('graph', <LegacyGraphRedirect />) },
            {
              path: 'personnel',
              element: <PersonnelDirectory />,
            },
            {
              path: 'project/:id/*',
              element: <LegacyProjectRedirect />,
            },
          ],
        },
        {
          path: 'settings',
          element: <SettingLayout />,
          errorElement: <ErrorPage />,
          children: [
            {
              path: 'order-management',
              element: gated('orders', <OrderManagement />),
            },
            { path: 'my-likes', element: gated('likes', <MyLikes />) },
            {
              path: 'my-collections',
              element: gated('collections', <MyCollections />),
            },
            {
              path: 'account-bindings',
              element: gated('accountBindings', <AccountBindings />),
            },
            {
              path: 'model',
              element: <ModelSettings />,
            },
            {
              path: 'profile',
              element: <ProfileLayout />,
              errorElement: <ErrorPage />,
              children: [
                { index: true, element: <ProfileMyInfo /> },
                { path: 'my-info', element: <ProfileMyInfo /> },
                { path: 'api-key', element: <ProfileApiKey /> },
                { path: 'usage', element: <ProfileUsage /> },
                { path: 'purchase', element: <ProfilePurchase /> },
              ],
            },
            {
              path: 'organization',
              element: <OrganizationManagement />,
            },
            {
              path: 'personnel',
              element: <Personnel />,
            },
          ],
        },
        {
          path: 'settings/tag-group',
          element: gated(
            'tags',
            <LegacyNamespaceRedirect section="tags" tab="groups" />,
          ),
        },
        {
          path: 'settings/tag',
          element: gated(
            'tags',
            <LegacyNamespaceRedirect section="tags" tab="tags" />,
          ),
        },
        {
          path: 'settings/synonym',
          element: gated(
            'synonyms',
            <LegacyNamespaceRedirect section="lexicon" tab="synonyms" />,
          ),
        },
        {
          path: 'settings/industry-term',
          element: gated(
            'industryTerms',
            <LegacyNamespaceRedirect section="lexicon" tab="terms" />,
          ),
        },
      ],
    },
    // 联系售前页面：公开路由，无需登录，刷新不会触发全局认证接口
    { path: '/version', element: gated('purchase', <Version />) },
    {
      path: 'invite',
      element: gated('invite', <Invite />),
      errorElement: <ErrorPage />,
    },
    ...adminRoutes,
    { path: '*', element: <ErrorPage /> },
]

export const router = createBrowserRouter(routeObjects, {
  basename: import.meta.env.BASE_URL,
})

export default router
