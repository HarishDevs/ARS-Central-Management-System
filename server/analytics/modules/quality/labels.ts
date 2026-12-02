import "server-only";
import { qualityCheckSql } from "@/lib/db/repositories/analytics-center.repository";

// v1.106.0 (D-604): each check's label, module and "where to fix", read from
// the one definition of the 14 checks (no second copy of their texts).
const DEFINITIONS = qualityCheckSql({ kind: "ORGANISATION", label: "Whole organisation" }, { id: 0, roles: [] }, "2000-01-01");
export const QUALITY_CHECK_LABEL: Record<string, string> = Object.fromEntries(DEFINITIONS.map((check) => [check.key, check.label]));
export const QUALITY_CHECK_FIX: Record<string, string> = Object.fromEntries(DEFINITIONS.map((check) => [check.key, check.fix]));
export const QUALITY_CHECK_MODULE: Record<string, string> = Object.fromEntries(DEFINITIONS.map((check) => [check.key, check.module]));
