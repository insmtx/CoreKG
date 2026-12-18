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
import { palette as needlePalette } from '@neo4j-ndl/base/lib/tokens/js/tokens'
import { baseArcTheme } from '../common'

// 界面外壳颜色统一使用 Pimcore 设计令牌；仅保留尚无对应令牌的 NDL 第三方 token。
export const stopIconColor = 'var(--color-danger)'
export const primaryLightColor = 'var(--color-primary)'

// These and colors in dark theme from light palette are to be translated to corresponding
// version in dark palette when available
const NDLColors = {
  neutral: {
    '70': {
      opacity50:
        'color-mix(in srgb, var(--color-text-tertiary) 50%, transparent)',
      opacity60:
        'color-mix(in srgb, var(--color-text-tertiary) 60%, transparent)',
    },
  },
}

export const base = {
  ...baseArcTheme,
  name: 'base',
  // Text colors
  primaryText: 'var(--color-text-primary)',
  secondaryText: 'var(--color-text-tertiary)',
  inputText: 'var(--color-text-primary)',
  headerText: 'var(--color-text-primary)',
  asideText: 'var(--color-text-primary)',
  link: 'var(--color-primary)',
  linkHover: 'var(--color-primary-hover)',
  topicText: 'var(--color-primary)',
  preText: 'var(--color-text-primary)',
  promptText: 'var(--color-text-tertiary)',
  neo4jBlue: 'var(--color-primary)',
  darkBlue: 'var(--color-primary-hover)',

  // Design system colors
  primary: 'var(--color-primary)',
  primary50: 'var(--color-primary-hover)',

  // Backgrounds
  primaryBackground: 'var(--color-bg-page)',
  secondaryBackground: 'var(--color-bg-surface)',
  editorBackground: 'var(--color-bg-surface)',
  drawerBackground: 'var(--color-text-primary)',
  topicBackground: 'var(--color-bg-page)',
  preBackground: 'var(--color-bg-page)',
  alteringTableRowBackground: 'var(--color-bg-page)',
  frameCommandBackground: 'var(--color-bg-page)',
  runnableBackground: 'var(--color-bg-page)',
  teaserCardBackground: 'var(--color-bg-surface)',
  hoverBackground: 'var(--color-text-secondary)',

  // Fonts
  primaryFontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
  drawerHeaderFontFamily:
    "'Open Sans', 'HelveticaNeue-Light', 'Helvetica Neue Light', 'Helvetica Neue', Helvetica, Arial, sans-serif",
  streamlineFontFamily: 'streamline',
  editorFont:
    '"Fira Code", "Monaco", "Lucida Console", Courier, monospace !important;',
  codeBlockFont: '"Fira Code", "Monaco", "Lucida Console", Courier, monospace',

  // Shadows
  standardShadow:
    '0px 0px 2px color-mix(in srgb, var(--color-text-primary) 10%, transparent), 0px 1px 2px color-mix(in srgb, var(--color-text-primary) 8%, transparent), 0px 1px 4px color-mix(in srgb, var(--color-text-primary) 8%, transparent)',

  // Headers
  primaryHeaderText: 'var(--color-bg-surface)',

  // User feedback colors
  success: 'var(--color-success)',
  error: 'var(--color-danger)',
  warning: 'var(--color-warning)',
  auth: 'var(--color-primary)',
  info: 'var(--color-primary)',

  // Buttons
  primaryButtonText: 'var(--color-bg-surface)',
  primaryButtonBackground: 'var(--color-primary)',
  secondaryButtonText: 'var(--color-text-tertiary)',
  secondaryButtonBorder: '1px solid var(--color-border)',
  secondaryButtonBackground: 'transparent',
  secondaryButtonTextHover: 'var(--color-bg-surface)',
  secondaryButtonBorderHover: '1px solid var(--color-border)',
  secondaryButtonBackgroundHover: 'var(--color-text-tertiary)',
  formButtonBorder: '1px solid var(--color-border)',
  formButtonBorderHover: '1px solid var(--color-primary)',
  formButtonBackgroundHover: 'var(--color-bg-page)',
  editModeButtonText: 'var(--color-warning)',

  // Borders
  frameBorder: 'none',
  inFrameBorder: '1px solid var(--color-border)',
  topicBorder: '1px solid var(--color-border)',
  drawerSeparator: '1px solid var(--color-border)',
  monacoEditorBorder: '1px solid var(--color-border)',

  // Frame
  frameSidebarBackground: 'var(--color-bg-surface)',
  frameTitlebarText: 'var(--color-text-tertiary)',
  frameControlButtonTextColor: 'var(--color-text-secondary)',
  frameButtonTextColorLegacy: 'var(--color-text-primary)',
  frameButtonTextColor: needlePalette.light.neutral.text.weaker,
  frameButtonHoverBackground: needlePalette.light.neutral.hover,
  frameButtonActiveBackground: needlePalette.light.neutral.pressed,
  frameNodePropertiesPanelIconTextColor: 'var(--color-text-tertiary)',
  streamBackgroundColor:
    'color-mix(in srgb, var(--color-primary-bg) 70%, transparent)',
  frameBackground: 'transparent',
  accordionContentBackground: 'var(--color-bg-surface)',
  currentEditIconColor: 'var(--color-text-tertiary)',

  // Info message
  infoBackground: needlePalette.light.primary.bg.weak,
  infoBorder: `1px solid ${needlePalette.light.primary.border.weak}`,
  infoIconColor: needlePalette.light.primary.icon,

  // Code block
  codeBlockBackground: 'var(--color-bg-page)',
  codeBlockTextColor: needlePalette.light.primary.text,
  codeBlockHoveBackground: needlePalette.light.primary.hover.weak,
}

export const light = {
  ...base,
  name: 'light',
}

export const dark = light
