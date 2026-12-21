import { initReactI18next } from 'react-i18next'
import i18n from '../src/locales'
import zhCommon from '../src/locales/zh-CN/common.json'
import zhMessages from '../src/locales/zh-CN/messages.json'
import zhPages from '../src/locales/zh-CN/pages.json'
import enCommon from '../src/locales/en-US/common.json'
import enMessages from '../src/locales/en-US/messages.json'
import enPages from '../src/locales/en-US/pages.json'

let initialized = false

export async function initTestI18n(): Promise<void> {
  if (initialized || i18n.isInitialized) {
    initialized = true
    return
  }
  i18n.use(initReactI18next)
  await i18n.init({
    lng: 'zh-CN',
    fallbackLng: 'zh-CN',
    defaultNS: 'common',
    ns: ['common', 'messages', 'pages'],
    resources: {
      'zh-CN': { common: zhCommon, messages: zhMessages, pages: zhPages },
      'en-US': { common: enCommon, messages: enMessages, pages: enPages },
    },
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  })
  initialized = true
}
