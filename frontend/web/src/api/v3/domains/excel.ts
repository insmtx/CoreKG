import type { ExcelAskResponse } from '@corekg/contracts'
import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { UnsupportedCommandError } from '../legacy'
import { textToLegacyStream } from '../sse'

interface SheetDto {
  id: string
  document_id: string
  sheet_index: number
  name: string
  header_row: number
  total_rows: number
  total_columns: number
  columns: Array<{ source_name: string; name: string; type: string }>
}

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

async function sheetsOf(documentPublicId: string): Promise<SheetDto[]> {
  const body = await rest<{ items: SheetDto[] }>(
    'GET',
    `/v3/excel/sheets?document_id=${encodeURIComponent(documentPublicId)}`,
  )
  return body.items
}

const listExcelSheet = async (data: any) => {
  const fileIds: unknown[] = Array.isArray(data?.forest_file_ids) ? data.forest_file_ids : []
  const sheetList: Array<Record<string, unknown>> = []
  for (const fileId of fileIds) {
    for (const sheet of await sheetsOf(publicIdOf(idOf(fileId)))) {
      sheetList.push({
        ...sheet,
        id: numericId(sheet.id),
        document_id: numericId(sheet.document_id),
      })
    }
  }
  return { sheet_list: sheetList }
}

/** Legacy chat was per file; V3 answers an Excel file through the sheet QA route. */
const fileChat = async (data: any) => {
  const documentId = publicIdOf(idOf(data?.file_id))
  const sheets = await sheetsOf(documentId)
  if (sheets.length === 0) {
    throw new UnsupportedCommandError('chat.FileChat: not an excel file')
  }
  const answer = await rest<ExcelAskResponse>('POST', '/v3/excel/ask', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    sheet_ids: sheets.map((sheet) => sheet.id),
    question: String(data?.question ?? ''),
  })
  return { body: textToLegacyStream(answer.answer) }
}

export const excelCommands = {
  'forest.ListExcelSheet': listExcelSheet,
  'chat.FileChat': fileChat,
}
