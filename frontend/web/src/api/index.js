import config from '@/config'
import { chat, chatFile } from './chat'
import { send } from './request'

// 模型列表
export { listCustomModel as listModel }
// 获取模型详情
export const getModelDetail = (sessionId) =>
  send('chat.GetChatModelDetail', { id: sessionId })

/** 根据session_id获取信息 */
export const getSessionInfo = (body) => send('chat.GetSessionInfo', body)

export const listEmployee = (body) => send('account.ListEmployeeNickID', body)

export const removeChatSession = (id) => send('chat.RemoveChatSession', { id })
export const renameChatSession = (body) => send('chat.RenameChatSession', body)
export const moveChatSession = (body) => send('chat.MoveSession', body)

// chat
export const createSession = (body) => send('chat.NewChatSession', body)
export const getSessionHistory = (body) => send('chat.ListChatSession', body)
export const getSessionChats = (body) => send('chat.ListSessionChats', body)
export const createStream = (body) => send('chat.NewChatQuestionStream', body)
export const sendStream = (body) => chat('chat.ChatQuestionStream', body)
export const setTopChatSession = (id) => send('chat.SetTopChatSession', { id })

// 智能判题
export const reviewQuestion = (body) =>
  chatFile('agent_cj.ReviewQuestion', body)
export const getReviewQuestion = (body) =>
  send('agent_cj.ReviewQuestionList', body)

// 配置模型
/** 创建模型 */
export const createCustomModel = (body) => send('chat.CreateModel', body)
/** 删除模型 */
export const deleteCustomModel = (body) => send('chat.DeleteModel', body)
/** 模型列表 */
export const listCustomModel = (body) => send('chat.ListModel', body)
/** 修改模型 */
export const updateCustomModel = (body) => send('chat.UpdateModel', body)
/** 测试模型 */
export const testCustomModel = (body) => send('chat.ModelTest', body)
/** 获取模型详细信息用于编辑 */
export const getCustomModelDetail = (body) => send('chat.GetModelDetail', body)

// coze
export const getCoze = (body) => send('account.LoginCoze', body)

/** 同步coze */
export const syncCoze = (body) => send('chat.CreateCozePlugin', body)
