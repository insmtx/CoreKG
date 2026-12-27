import { describe, expect, it } from 'vitest'
import type { RouteObject } from 'react-router-dom'
import { routeObjects } from '../src/router'

/** Join a route's path with its ancestors, keeping absolute child paths. */
function flatten(routes: RouteObject[], parent = ''): string[] {
  return routes.flatMap((route) => {
    const path = route.path ?? ''
    const full = path.startsWith('/')
      ? path
      : [parent.replace(/\/$/, ''), path].filter(Boolean).join('/')
    const current = `/${full.replace(/^\//, '')}`
    return [current, ...flatten(route.children ?? [], current)]
  })
}

describe('router', () => {
  it('exports the legacy page table plus the V3 admin pages', () => {
    expect(Array.isArray(routeObjects)).toBe(true)
    const paths = new Set(flatten(routeObjects))

    for (const expected of [
      '/login',
      '/register',
      '/callback',
      '/cli/authorize',
      '/global-pilot',
      '/search',
      '/QA',
      '/global',
      '/docs',
      '/docs/*',
      '/graph',
      '/namespaces',
      '/namespaces/:id/overview',
      '/namespaces/:id/sources',
      '/namespaces/:id/docs',
      '/namespaces/:id/workflows',
      '/namespaces/:id/capabilities',
      '/namespaces/:id/settings',
      '/namespaces/:id/tasks',
      '/namespaces/:id/chunks',
      '/namespaces/:id/acl',
      '/namespaces/:id/graph/ontology',
      '/settings/model',
      '/settings/my-likes',
      '/settings/profile/my-info',
      '/settings/profile/api-key',
      '/personnel',
      '/project/:id/*',
      '/version',
      '/admin',
      '/admin/login-settings',
      '/admin/jwt-settings',
      '/admin/integrations',
      '/admin/models',
      '/admin/ontologies',
      '/admin/ontologies/:id',
      '/admin/audit',
      '/bootstrap',
    ]) {
      expect(paths, `missing route ${expected}`).toContain(expected)
    }
  })
})
