// v1.101.0 (D-532): the Ticket board's loaders moved to the shared Analytics
// foundation (server/analytics/modules/tickets/data.ts). This path stays for
// existing imports (the v1.99.0 tests, the export route).
export * from "@/server/analytics/modules/tickets/data";
