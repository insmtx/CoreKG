import type { ThemeConfig } from 'antd'
import { color, fontFamily, fontSize, radius } from './tokens'

/**
 * 由设计令牌构建 antd 主题。旧组件覆盖项保留原值，只把主色统一到令牌，
 * 避免一次改动波及所有历史页面。
 */
export function buildAntdTheme(): ThemeConfig {
  return {
    token: {
      colorPrimary: color.primary,
      colorInfo: color.primary,
      colorSuccess: color.success,
      colorWarning: color.warning,
      colorError: color.danger,
      colorText: color.textPrimary,
      colorTextSecondary: color.textSecondary,
      colorTextTertiary: color.textTertiary,
      colorBorder: color.border,
      colorBgLayout: color.bgPage,
      borderRadius: radius.control,
      fontFamily,
      fontSize: fontSize.body,
    },
    components: {
      Table: {
        headerBorderRadius: 0,
        headerBg: '#E6E6E6',
        borderColor: '#F0F0F0',
      },
      Input: {
        hoverBorderColor: color.primary,
      },
      Radio: {
        colorPrimaryBorder: color.primary,
        colorPrimaryHover: color.primary,
        colorPrimary: color.primary,
      },
      Tree: {
        colorPrimary: color.primary,
        colorPrimaryHover: color.primary,
        colorPrimaryBorder: color.primary,
        colorWhite: '#fff',
        colorBorder: '#C4C8CC',
        fontSizeLG: 14,
        colorText: '#0C1F17',
        directoryNodeSelectedBg: '#9194971A',
        nodeSelectedBg: '#9194971A',
        nodeHoverBg: '#9194971A',
        nodeHoverColor: '#0C1F17',
        indentSize: 30,
        titleHeight: 30,
        controlInteractiveSize: 14,
        lineHeight: 1,
        marginXS: 0,
        paddingXS: 5,
        borderRadius: 4,
        fontWeightStrong: 500,
      },
      Select: {
        hoverBorderColor: color.primary,
        activeBorderColor: color.primary,
      },
      Switch: {
        colorPrimary: color.primary,
        colorPrimaryHover: color.primaryHover,
      },
      Steps: {
        colorPrimary: color.primary,
      },
      Modal: {
        colorPrimary: color.primary,
      },
      Button: {
        colorPrimary: color.primary,
        colorPrimaryHover: color.primaryHover,
        colorPrimaryActive: color.primaryHover,
        colorPrimaryText: color.primary,
        colorLink: color.primary,
        colorInfo: color.primary,
      },
      Checkbox: {
        colorBgContainerDisabled: '#CEEBFF',
        colorTextDisabled: '#ffffff',
      },
      Spin: {
        colorPrimary: color.primary,
      },
    },
  }
}

/** 让错误提示停留到可读，避免一闪而过。 */
export const feedbackConfig = { duration: 4, maxCount: 5 }
