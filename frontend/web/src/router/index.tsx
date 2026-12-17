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
} from '@/v3/shell/LegacyRedirects'
import { LoginGlobalProvider } from '@/utils/useLoginGlobalData'
import { withSuspense } from '@/utils/withSuspense'
import AuthRouter from './AuthRouter'
import { DocsAuth } from './DocsAuth'
import ErrorPage from './ErrorPage'

const CADDetailView = withSuspense(
  lazy(() => import('@/pages/app/docs/cad/components/FileDetailView')),
)
const CADBaseDetail = withSuspense(
  lazy(() => import('@/pages/app/docs/cad/index')),
)
const Excel = withSuspense(lazy(() => import('@/pages/app/docs/excel/index')))
const DB = withSuspense(lazy(() => import('@/pages/app/docs/db/index')))
const WordCloudPage = withSuspense(
  lazy(() => import('@/pages/app/docs/detail/WordCloudPage')),
)
const FileDetailView = withSuspense(
  lazy(() => import('@/pages/app/docs/detail/components/FileDetailView')),
)
const FileEditView = withSuspense(
  lazy(() => import('@/pages/app/docs/detail/components/FileEditView')),
)
const KnowledgeBaseDetail = withSuspense(
  lazy(() => import('@/pages/app/docs/detail/index')),
)

const QALibraryDetail = withSuspense(
  lazy(() => import('@/pages/app/docs/qa/index')),
)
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
const NamespaceDocs = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceDocsPage,
    })),
  ),
)
const NamespaceWorkflows = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceWorkflowsPage,
    })),
  ),
)
const NamespaceTags = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceTagsPage,
    })),
  ),
)
const NamespaceLexicon = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceLexiconPage,
    })),
  ),
)
const NamespaceGraphList = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceGraphListPage,
    })),
  ),
)
const NamespaceGraphDetail = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceGraphDetailPage,
    })),
  ),
)
const NamespaceGraphEdit = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceGraphEditPage,
    })),
  ),
)
const NamespaceGraphSearch = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceGraphSearchPage,
    })),
  ),
)
const NamespaceExcel = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceExcelPage,
    })),
  ),
)
const NamespaceQa = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceQaPage,
    })),
  ),
)
const NamespaceSearch = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespaceAdapters').then((module) => ({
      default: module.NamespaceSearchPage,
    })),
  ),
)
const NamespaceCapabilities = withSuspense(
  lazy(() =>
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceCapabilitiesPage,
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

const Auth = withSuspense(lazy(() => import('@/pages/auth')))
const Global = withSuspense(lazy(() => import('@/pages/global')))
const Project = withSuspense(lazy(() => import('@/pages/project')))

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
              index: true,
              element: <LegacyNamespaceRedirect section="docs" />,
            },
            {
              path: 'docs',
              element: (
                <DocsAuth>
                  <Outlet />
                </DocsAuth>
              ),
              children: [
                {
                  path: 'detail/:id',
                  element: <KnowledgeBaseDetail />,
                },
                {
                  path: 'detail/:id/folder/:folderId',
                  element: <KnowledgeBaseDetail />,
                },
                {
                  path: 'detail/:id/file/:fileId',
                  element: <FileDetailView />,
                },

                {
                  path: 'detail/:id/file/:fileId/edit',
                  element: <FileEditView />,
                },
                {
                  path: 'excel/:id',
                  element: <Excel />,
                },
                {
                  path: 'excel/:id/folder/:folderId',
                  element: <Excel />,
                },
                {
                  path: 'db/:id/*',
                  element: <DB />,
                },
                {
                  path: 'cad/:id',
                  element: gated('cad', <CADBaseDetail />),
                },
                {
                  path: 'cad/:id/folder/:folderId',
                  element: gated('cad', <CADBaseDetail />),
                },
                {
                  path: 'cad/:id/file/:fileId',
                  element: gated('cad', <CADDetailView />),
                },
                {
                  path: 'qa/:id',
                  element: <QALibraryDetail />,
                },
                {
                  path: ':id/wordcloud',
                  element: gated('wordCloud', <WordCloudPage />),
                },
                {
                  path: ':id/knowledge-graph',
                  element: gated('mindMap', <WordCloudPage />),
                },
              ],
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
                { path: 'docs', element: <NamespaceDocs /> },
                { path: 'search', element: <NamespaceSearch /> },
                { path: 'workflows', element: <NamespaceWorkflows /> },
                { path: 'tags', element: <NamespaceTags /> },
                { path: 'lexicon', element: <NamespaceLexicon /> },
                { path: 'graph', element: <NamespaceGraphList /> },
                { path: 'graph/detail', element: <NamespaceGraphDetail /> },
                { path: 'graph/edit', element: <NamespaceGraphEdit /> },
                {
                  path: 'graph/search-relationship',
                  element: <NamespaceGraphSearch />,
                },
                { path: 'excel', element: <NamespaceExcel /> },
                { path: 'qa', element: <NamespaceQa /> },
                { path: 'capabilities', element: <NamespaceCapabilities /> },
                { path: 'database', element: <NamespaceDatabase /> },
                { path: 'settings', element: <NamespaceSettings /> },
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
              element: gated('history', <Project />),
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
