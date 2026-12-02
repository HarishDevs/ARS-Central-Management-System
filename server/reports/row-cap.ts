import { AsyncLocalStorage } from "node:async_hooks";

// v1.7.0 (C02) → v1.108.0 (D-621): the row cap of a report run. A background
// export runs its report inside rowCap.run(50_000, …) (PDF 5,000); everything
// else (the screen, direct downloads, schedules) has no store and keeps the
// 5,000-row default. Its own file so the Analytics module exporters can read the
// same cap without importing the catalogue (which imports them).
export const rowCap = new AsyncLocalStorage<number>();
