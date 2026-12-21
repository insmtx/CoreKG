import type {
  ExcelAskRequest,
  ExcelAskResponse,
  ExcelRowsResponse,
  ExcelSheetListResponse,
} from '@corekg/contracts'
import { queryOf, rest } from '../client'

const enc = encodeURIComponent

export function listExcelSheets(
  params: { namespaceId: string } | { documentId: string },
): Promise<ExcelSheetListResponse> {
  const query =
    'namespaceId' in params
      ? { namespace_id: params.namespaceId }
      : { document_id: params.documentId }
  return rest('GET', `/v3/excel/sheets${queryOf(query)}`)
}

export function listExcelRows(
  sheetId: string,
  offset: number,
  limit: number,
): Promise<ExcelRowsResponse> {
  return rest(
    'GET',
    `/v3/excel/sheets/${enc(sheetId)}/rows${queryOf({ offset, limit })}`,
  )
}

export function askExcel(input: ExcelAskRequest): Promise<ExcelAskResponse> {
  return rest('POST', '/v3/excel/ask', input)
}
