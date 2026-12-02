import "server-only";
import { rowCap } from "@/server/reports/row-cap";
import { EXPORT_MAX_ROWS } from "@/server/analytics/core/export";

// v1.108.0 (D-621): how many rows a module exporter may load. A direct download
// (the shared export route) has no cap set, so it stays at EXPORT_MAX_ROWS
// (5,000) exactly as before; a Report Centre background export of the same
// register runs inside rowCap (50,000 for CSV / Excel, 5,000 for PDF), the cap
// the background export has had since v1.7.0. Permissions are not involved here:
// the gate (route or report run) has already checked them.
export const exportRowLimit = (): number => rowCap.getStore() ?? EXPORT_MAX_ROWS;
