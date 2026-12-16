import { lazy, type ReactNode } from 'react'
import { Outlet, createBrowserRouter, type RouteObject } from 'react-router-dom'
import { adminRoutes } from '@/v3/router'
import { FeatureGate } from '@/v3/FeatureGate'
import type { FeatureKey } from '@/config/features'
import AppLayout from '@/pages/app/layout'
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

const Docs = withSuspense(lazy(() => import('@/pages/app/docs/index')))
const QALibraryDetail = withSuspense(
  lazy(() => import('@/pages/app/docs/qa/index')),
)
const QA = withSuspense(lazy(() => import('@/pages/app/home/QA')))
const Home = withSuspense(lazy(() => import('@/pages/app/home/index')))
const GlobalHome = withSuspense(
  lazy(() => import('@/pages/app/home/GlobalHome')),
)
const Search = withSuspense(lazy(() => import('@/pages/app/home/search')))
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

const Graph = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphListPage').then((module) => ({ default: module.GraphListPage })),
  ),
)
const GraphDetail = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphDetailPage').then((module) => ({
      default: module.GraphDetailPage,
    })),
  ),
)
const GraphEdit = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/GraphEditPage').then((module) => ({ default: module.GraphEditPage })),
  ),
)
const GraphSearchRelationship = withSuspense(
  lazy(() =>
    import('@/v3/pages/graph/SearchRelationshipPage').then((module) => ({
      default: module.SearchRelationshipPage,
    })),
  ),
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
    import('@/v3/pages/namespace/NamespacePages').then((module) => ({
      default: module.NamespaceWorkflowsPage,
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

const TagGroupManagement = withSuspense(
  lazy(() => import('@/pages/settings/TagGroup')),
)
const TagManagement = withSuspense(lazy(() => import('@/pages/settings/Tag')))
const SynonymManagement = withSuspense(
  lazy(() => import('@/pages/settings/Synonym')),
)
const IndustryTermManagement = withSuspense(
  lazy(() => import('@/pages/settings/IndustryTerm')),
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
            // { index: true, element: <Home /> },
            { path: 'global', element: <GlobalHome /> },
            { path: 'search', element: <Search /> },
            { path: 'QA', element: <QA /> },
            { path: 'announcement/:id?', element: gated('announcement', <Announcement />) },
            {
              path: 'docs',
              index: true,
              element: <Docs />,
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
                { path: 'workflows', element: <NamespaceWorkflows /> },
                { path: 'capabilities', element: <NamespaceCapabilities /> },
                { path: 'database', element: <NamespaceDatabase /> },
                { path: 'settings', element: <NamespaceSettings /> },
              ],
            },
            {
              path: 'graph',
              children: [
                {
                  index: true,
                  element: gated('graph', <Graph />),
                },
                {
                  children: [
                    {
                      path: 'detail',
                      element: gated('graph', <GraphDetail />),
                    },
                    {
                      path: 'edit',
                      element: gated('graph', <GraphEdit />),
                    },
                    {
                      path: 'search-relationship',
                      element: gated('graph', <GraphSearchRelationship />),
                    },
                  ],
                },
              ],
            },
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
            {
              path: 'tag-group',
              element: gated('tags', <TagGroupManagement />),
            },
            {
              path: 'tag',
              element: gated('tags', <TagManagement />),
            },
            {
              path: 'synonym',
              element: gated('synonyms', <SynonymManagement />),
            },
            {
              path: 'industry-term',
              element: gated('industryTerms', <IndustryTermManagement />),
            },
          ],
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
