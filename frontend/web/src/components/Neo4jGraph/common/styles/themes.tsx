/*
 * Copyright (c) "Neo4j"
 * Neo4j Sweden AB [http://neo4j.com]
 *
 * This file is part of Neo4j.
 *
 * Neo4j is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */
import React from 'react'
import { ThemeProvider } from 'styled-components'

// 组件主题值引用 Pimcore 设计令牌，供 styled-components 与内联样式共用。
export const baseArcTheme = {
  name: 'base',
  // Text colors
  primaryText: 'var(--color-text-primary)',
  link: 'var(--color-primary)',

  // Backgrounds
  primaryBackground: 'var(--color-bg-page)',
  editorBackground: 'var(--color-bg-surface)',
  alteringTableRowBackground: 'var(--color-bg-page)',

  // Fonts
  primaryFontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  drawerHeaderFontFamily:
    "'Open Sans', 'HelveticaNeue-Light', 'Helvetica Neue Light', 'Helvetica Neue', Helvetica, Arial, sans-serif",

  // Shadows
  standardShadow:
    '0px 0px 2px color-mix(in srgb, var(--color-text-primary) 10%, transparent), 0px 1px 2px color-mix(in srgb, var(--color-text-primary) 8%, transparent), 0px 1px 4px color-mix(in srgb, var(--color-text-primary) 8%, transparent)',

  // Borders
  inFrameBorder: '1px solid var(--color-border)',

  // Frame
  frameSidebarBackground: 'var(--color-bg-surface)',
  frameControlButtonTextColor: 'var(--color-text-secondary)',
  frameButtonTextColor: 'var(--color-text-tertiary)',
  frameButtonHoverBackground:
    'color-mix(in srgb, var(--color-text-tertiary) 10%, transparent)',
  frameButtonActiveBackground:
    'color-mix(in srgb, var(--color-text-tertiary) 20%, transparent)',
  frameNodePropertiesPanelIconTextColor: 'var(--color-text-tertiary)',
  frameBackground: 'var(--color-bg-surface)',

  // Info message
  infoBackground: 'var(--color-primary-bg)',
  infoBorder: '1px solid var(--color-primary)',
  infoIconColor: 'var(--color-primary)',
}

export const light = {
  ...baseArcTheme,
  name: 'LIGHT',
}

/**
 * Get Theme provider for Arc components, default is LIGHT theme
 * @param children
 * @param theme if provided used as theme instead of default LIGHT
 * @constructor
 */
export const ArcThemeProvider = ({
  children,
  theme,
}: {
  children: JSX.Element
  theme?: typeof baseArcTheme
}) => <ThemeProvider theme={theme ?? light}>{children}</ThemeProvider>
