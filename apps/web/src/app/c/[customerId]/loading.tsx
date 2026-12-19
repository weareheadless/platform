import "./loading.css";

/**
 * What the window shows while the next tab's data is read.
 *
 * A tab switch used to leave the old page on screen until the whole render finished, so a
 * second and a half of reading looked like a dead click. The shape below is the same on every
 * screen — a title, one large surface, then rows — so the click lands immediately and the
 * content replaces its own outline.
 */
export default function CustomerLoading() {
  return (
    <div className="tab-loading" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="tab-loading-head" aria-hidden="true">
        <span className="tab-loading-bar" />
        <span className="tab-loading-chip" />
      </div>
      <div className="tab-loading-hero" aria-hidden="true" />
      <div className="tab-loading-row" aria-hidden="true" />
      <div className="tab-loading-row" aria-hidden="true" />
    </div>
  );
}
