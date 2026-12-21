export function moduleFromUrl(url: string): string {
  let pathname = url;
  let search = '';
  try {
    const parsed = new URL(url);
    pathname = parsed.pathname;
    search = parsed.search;
  } catch {
    const queryIndex = url.indexOf('?');
    if (queryIndex >= 0) {
      pathname = url.slice(0, queryIndex);
      search = url.slice(queryIndex);
    }
  }
  if (url.startsWith('file:')) return '本地缺陷夹具页';
  if (pathname === '/' || pathname === '') return '首页';
  if (pathname === '/login') return '登录页';
  if (pathname === '/bootstrap') return '初始化向导';
  if (pathname === '/admin') return '管理后台';
  if (pathname === '/admin/login-settings') return '登录配置';
  if (pathname === '/admin/jwt-settings') return 'JWT 配置';
  if (pathname === '/admin/integrations') return '集成配置';
  if (pathname === '/admin/models') return '模型管理';
  if (pathname === '/namespaces') return '命名空间';
  if (/^\/namespaces\/[^/]+\/overview$/.test(pathname)) return '命名空间-概览';
  if (/^\/namespaces\/[^/]+\/sources$/.test(pathname)) return '命名空间-数据来源';
  if (/^\/namespaces\/[^/]+\/docs$/.test(pathname)) return '命名空间-文档';
  if (/^\/namespaces\/[^/]+\/workflows$/.test(pathname)) return '命名空间-工作流';
  if (/^\/namespaces\/[^/]+\/capabilities$/.test(pathname)) return '命名空间-能力插件';
  if (/^\/namespaces\/[^/]+\/database$/.test(pathname)) return '命名空间-数据库连接';
  if (/^\/namespaces\/[^/]+\/settings$/.test(pathname)) return '命名空间-设置';
  if (/^\/namespaces\/[^/]+$/.test(pathname)) return '命名空间-详情';
  if (pathname === '/graph') return '语义图谱-列表';
  if (pathname === '/graph/detail') return '语义图谱-详情';
  if (pathname === '/graph/edit') return '语义图谱-编辑';
  if (pathname === '/graph/search-relationship') return '语义图谱-关联查询';
  if (pathname === '/search') return '检索';
  if (pathname === '/QA') return '问答';
  if (pathname === '/docs') return '知识库文档';
  if (pathname === '/global') return '全局首页';
  if (search.includes('view=assets')) return '资产';
  return pathname;
}
