import axios from 'axios'
import globalConfig from '@/config'
import { showRequestErrorOnce } from '@/utils/notification'
import { HttpError, uploadWithProgress } from './v3/client'
import { runLegacy, UnsupportedCommandError } from './v3/legacy'
import './v3'

export { toLogin } from './v3/session'

const request = axios.create({
  baseURL: globalConfig.apiUrl,
  timeout: 600000000,
  headers: {
    Env: globalConfig.apiEnv,
    'Content-Type': 'application/json',
    'Accept-Language': window.__LANG,
  },
})

async function invoke(command: string, data: any, config?: any): Promise<any> {
  try {
    return await runLegacy(command, data, config)
  } catch (error) {
    if (error instanceof UnsupportedCommandError) {
      showRequestErrorOnce('该功能在 V3 暂未开放')
      throw error
    }
    if (error instanceof HttpError && error.status === 401) {
      throw error
    }
    const message = error instanceof Error ? error.message : String(error)
    if (message !== 'not login' && message !== 'workflow_test_run_error') {
      showRequestErrorOnce(message)
    }
    throw error
  }
}

export const send = (url: string, data: any, config?: any): Promise<any> =>
  invoke(url, data, config)

export const send2 = (url: string, data: any): Promise<any> =>
  invoke(url, data)

export const download = (
  url: string,
  data: any,
  defaultFilename?: string,
): Promise<any> => invoke(url, data, { download: true, defaultFilename })

export const _download = (url: string, query: any) => {
  return request.get(url, { params: query, responseType: 'blob' })
}

export const upload = (url: string, data: any, currentConfig?: any) => {
  let formData: FormData
  if (data instanceof FormData) {
    formData = data
  } else {
    formData = new FormData()
    for (const key in data) {
      formData.append(key, data[key])
    }
  }
  return invoke(url, formData, currentConfig)
}

// coze iframe
export const getExternalStatus = ({
  space_id,
  bot_id,
}: {
  space_id: string
  bot_id: string
}): Promise<any> => {
  return request.post('/coze/api/internal/agent/external_info', {
    space_id,
    bot_id,
  })
}

export const setExternalStatus = ({
  space_id,
  bot_id,
  status,
}: {
  space_id: string
  bot_id: string
  status: string
}): Promise<any> => {
  return request.post('/coze/api/internal/agent/set_external_status', {
    space_id,
    bot_id,
    status,
  })
}

export { uploadWithProgress }
