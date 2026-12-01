import { pageInfo, type PageInfo } from "@/server/analytics/core/paging";

// v1.101.0 (D-533; Stage 1 audit §4.1, from v1.99.0's ticket loadRegister): one
// server-side page of any register. The module gives the query (count + rows for
// an offset and limit); the page asked for is clamped by the count: a page past
// the end shows the last page (one more query), never an empty table. The same
// function serves the screen, its export (page 1, size = the export cap) and
// later the Report Centre.
export interface RegisterResult<Row> {
  rows: Row[];
  total: number;
}
export interface RegisterPage<Row> {
  rows: Row[];
  page: PageInfo;
}

export async function loadPagedRegister<Row>(fetch: (offset: number, limit: number) => Promise<RegisterResult<Row>>, page: number, size: number): Promise<RegisterPage<Row>> {
  let result = await fetch((page - 1) * size, size);
  let info = pageInfo(result.total, page, size);
  if (result.total > 0 && result.rows.length === 0 && info.page !== page) result = await fetch(info.offset, size);
  info = pageInfo(result.total, info.page, size);
  return { rows: result.rows, page: info };
}
