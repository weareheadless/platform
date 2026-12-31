import { useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Shell } from "../../src/components/owner-preview/Shell";
import { Today } from "../../src/components/owner-preview/Today";
import { Marketing } from "../../src/components/owner-preview/Marketing";
import { Spaces } from "../../src/components/owner-preview/Spaces";
import { todayData } from "./today";
import { marketingData } from "./marketing";
import { spacesData } from "./spaces";
import "../../src/components/owner-preview/shell.css";
import "../../src/components/owner-preview/marketing.css";
import "../../src/components/owner-preview/spaces.css";

function route() {
  const hash = location.hash.slice(1);
  const reviewed = hash.startsWith("reviewed/");
  return { reviewed, page: hash.replace(/^reviewed\//, "") || "today" };
}

function Preview() {
  const [{ page, reviewed }, setRoute] = useState(route);
  useLayoutEffect(() => {
    window.scrollTo(0, history.state?.top ?? 0);
  }, [page, reviewed]);
  useEffect(() => {
    history.scrollRestoration = "manual";
    function update() {
      setRoute(route());
    }
    function skip(event: MouseEvent) {
      if (!(event.target instanceof Element) || !event.target.closest(".ow-skip")) return;
      event.preventDefault();
      document.getElementById("ow-content")?.focus();
    }
    document.addEventListener("click", skip);
    window.addEventListener("popstate", update);
    return () => {
      document.removeEventListener("click", skip);
      window.removeEventListener("popstate", update);
    };
  }, []);
  function go(next: string) {
    const hash = "#" + (reviewed && next.startsWith("marketing") ? "reviewed/" : "") + next;
    if (hash === location.hash) return window.scrollTo(0, 0);
    history.replaceState({ top: window.scrollY }, "");
    history.pushState({ top: 0 }, "", hash);
    setRoute(route());
  }
  return <>
    <div id="review-bar">
      <span>{reviewed ? "Illustrative · 30 Dec" : "Preview · illustrative data"}</span>
      <a href={reviewed ? "#marketing" : "#reviewed/marketing"}>
        {reviewed ? "Show disconnected view" : "Try reviewed example"}
      </a>
    </div>
    <div id="screen" tabIndex={-1}>
      <Shell go={go} page={page} business="Susi MacDonald" site="susimacdonald.com">
        {page === "today" ? <Today go={go} data={todayData} />
          : page.startsWith("marketing") ?
            <Marketing page={page} go={go} reviewed={reviewed} data={marketingData} />
            : <Spaces page={page} go={go} data={spacesData} />}
      </Shell>
    </div>
  </>;
}

createRoot(document.getElementById("root")!).render(<Preview />);
