/** Public evidence detail: no internal auto-increment ids cross the boundary. */
export interface EvidenceResponse {
  public_id: string;
  /** Evidence kind, e.g. `document_passage` or `table_cell`. */
  type: string;
  page: number | null;
  block_id: string;
  content: string;
  created_at: string;
}
