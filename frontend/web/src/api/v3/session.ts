import useLocalStore from '@/stores/local'
import { showRequestErrorOnce } from '@/utils/notification'

/** Legacy behavior: warn once and drop the session, leaving routing to the guards. */
export const toLogin = () => {
  showRequestErrorOnce('登录信息已过期，请重新登录')
  useLocalStore.getState().setLogout()
}
