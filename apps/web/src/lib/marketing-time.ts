/** ISO instants in a review may have more fractional digits than Date.parse retains. */
export function compareReviewTimes(left: string, right: string) {
  const milliseconds = Date.parse(left) - Date.parse(right);
  if (milliseconds !== 0) return milliseconds;
  const remainder = (iso: string) => (/\.\d{3}(\d+)/.exec(iso)?.[1] ?? "").replace(/0+$/, "");
  const a = remainder(left), b = remainder(right);
  return a < b ? -1 : a > b ? 1 : 0;
}
