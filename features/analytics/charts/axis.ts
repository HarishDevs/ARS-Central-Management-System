// v1.104.0 (D-575; found in the v1.103 screenshots): the x-axis labels of the
// shared line chart. Before, every n-th label was drawn plus the last one, all
// centred on their point: the last label was cut at the right edge and could
// sit on top of the label before it (e.g. "29 Nov" over "30 Nov"). Now: at most
// `max` labels, evenly spaced, the last always shown; a regular label too close
// to the last one (less than a full step) is left out; the first label starts
// at its point and the last one ends at its point, so neither leaves the chart.
// Pure (unit-tested in tests/analytics/v1104-executive.test.ts).
export interface AxisLabel {
  index: number;
  anchor: "start" | "middle" | "end";
}

export function axisLabels(count: number, max = 8): AxisLabel[] {
  if (count <= 0) return [];
  if (count === 1) return [{ index: 0, anchor: "middle" }];
  const every = Math.max(1, Math.ceil(count / max));
  const last = count - 1;
  const picked: number[] = [];
  for (let index = 0; index < last; index += every) if (last - index >= every || index === 0) picked.push(index);
  // Two labels only: keep both, but never the first on top of the last.
  if (picked.length && last - picked[picked.length - 1]! < every && picked[picked.length - 1] !== 0) picked.pop();
  picked.push(last);
  return picked.map((index) => ({ index, anchor: index === 0 ? "start" : index === last ? "end" : "middle" }));
}
