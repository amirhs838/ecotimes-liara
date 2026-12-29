import { useEffect, useState, useSyncExternalStore } from "react";
import DesktopPage from "./DesktopPage";
import DivScrollSpyContainer from "./imports/DivScrollSpyContainer";
import LoadingScreen from "./LoadingScreen";
import { useHomeData, useHomeFailed } from "./lib/use-home-data";

const MOBILE_BASE_WIDTH = 390;
const DESKTOP_QUERY = "(min-width: 1024px)";

function subscribeToViewport(callback: () => void) {
  const media = window.matchMedia(DESKTOP_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function isDesktop() {
  return window.matchMedia(DESKTOP_QUERY).matches;
}

function MobileFrame() {
  const [scale, setScale] = useState(() => document.documentElement.clientWidth / MOBILE_BASE_WIDTH);
  const home = useHomeData();
  const failed = useHomeFailed();
  useEffect(() => {
    // The initial scale was already read before mounting the news cards.
    // Observe the resulting viewport without forcing a second layout here.
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(([entry]) => {
        const width = Math.round(entry.contentRect.width);
        if (width > 0 && width < 1024) setScale(width / MOBILE_BASE_WIDTH);
      });
      observer.observe(document.documentElement);
      return () => observer.disconnect();
    }
    const update = () => {
      const w = document.documentElement.clientWidth;
      setScale(w < 1024 ? w / MOBILE_BASE_WIDTH : 1);
    };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  if (!home && !failed) {
    return (
      <div className="lg:hidden">
        <LoadingScreen />
      </div>
    );
  }
  return (
    <div className="flex min-h-screen h-full w-full justify-center bg-white lg:hidden" dir="ltr">
      <div style={{ width: MOBILE_BASE_WIDTH, zoom: scale }}>
        <DivScrollSpyContainer />
      </div>
    </div>
  );
}

export default function App() {
  const desktop = useSyncExternalStore(subscribeToViewport, isDesktop);
  return desktop ? <DesktopPage /> : <MobileFrame />;
}
