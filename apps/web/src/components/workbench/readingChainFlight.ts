export interface ReadingChainPinFlight {
  readonly threadKey: string;
  readonly seq: number;
  readonly title: string;
  readonly stepLabels: readonly string[];
  readonly sourceRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly ownerDocument: Document;
}

const pendingFlights = new Map<string, ReadingChainPinFlight>();

export function queueReadingChainPinFlight(flight: ReadingChainPinFlight) {
  pendingFlights.set(flight.threadKey, flight);
}

export function consumeReadingChainPinFlight(
  threadKey: string,
  seq: number,
): ReadingChainPinFlight | null {
  const pending = pendingFlights.get(threadKey);
  if (!pending) return null;
  if (pending.seq !== seq) {
    if (pending.seq < seq) pendingFlights.delete(threadKey);
    return null;
  }
  pendingFlights.delete(threadKey);
  return pending;
}

// Smooth S-curve sampled across the arc so intermediate keyframes never kink.
function easeFlight(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export function animateReadingChainPinFlight(
  flight: ReadingChainPinFlight,
  targetTabEl: HTMLElement,
  panelEl?: HTMLElement | null,
) {
  const doc = targetTabEl.ownerDocument;
  const win = doc.defaultView;
  if (!win || doc !== flight.ownerDocument || !doc.body) return;
  if (win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  if (typeof targetTabEl.animate !== "function") return;

  const targetRect = targetTabEl.getBoundingClientRect();
  const { sourceRect } = flight;
  if (
    targetRect.width <= 0 ||
    targetRect.height <= 0 ||
    sourceRect.width <= 0 ||
    sourceRect.height <= 0
  ) {
    return;
  }

  const previewLines = flight.stepLabels.slice(0, 3);
  const ghostHeight = Math.min(
    Math.max(48 + previewLines.length * 22, 80),
    Math.min(sourceRect.height, 132),
  );
  const ghost = doc.createElement("div");
  ghost.setAttribute("aria-hidden", "true");
  ghost.dataset.readingChainFlightGhost = "true";
  ghost.className =
    "pointer-events-none fixed z-[200] overflow-hidden rounded-lg border border-primary/80 bg-popover px-2.5 py-2 text-foreground shadow-2xl ring-2 ring-primary/35";
  ghost.style.left = `${sourceRect.left}px`;
  ghost.style.top = `${sourceRect.top}px`;
  ghost.style.width = `${sourceRect.width}px`;
  ghost.style.height = `${ghostHeight}px`;
  ghost.style.transformOrigin = "center center";
  ghost.style.willChange = "transform, opacity";

  const header = doc.createElement("div");
  header.className =
    "mb-1.5 flex items-center gap-1.5 border-b border-border/80 pb-1 text-xs font-semibold";
  const dot = doc.createElement("span");
  dot.className = "size-2 shrink-0 rounded-full bg-primary";
  const titleEl = doc.createElement("span");
  titleEl.className = "truncate";
  titleEl.textContent = flight.title;
  header.append(dot, titleEl);
  ghost.append(header);

  for (const label of previewLines) {
    const row = doc.createElement("div");
    row.className = "truncate py-0.5 font-mono text-2xs text-foreground/85";
    row.textContent = label;
    ghost.append(row);
  }

  doc.body.append(ghost);

  const startCx = sourceRect.left + sourceRect.width / 2;
  const startCy = sourceRect.top + ghostHeight / 2;
  const endCx = targetRect.left + targetRect.width / 2;
  const endCy = targetRect.top + targetRect.height / 2;
  const dx = endCx - startCx;
  const dy = endCy - startCy;
  const endScale = Math.max(0.1, Math.min(0.24, targetRect.width / sourceRect.width));
  // Gentle downward-bowed or viewport-clamped arc so the flying card never clips off the top edge.
  const arcOffset = Math.min(48, Math.max(20, Math.hypot(dx, dy) * 0.045));

  const samples = 20;
  const keyframes: Keyframe[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const p = easeFlight(t);
    const x = dx * p;
    const rawY = dy * p + Math.sin(Math.PI * p) * arcOffset;
    const scale =
      t < 0.1
        ? 1 + 0.025 * Math.sin((t / 0.1) * Math.PI)
        : 1 - (1 - endScale) * Math.pow((p - 0.02) / 0.98, 0.9);
    const clampedScale = Math.max(endScale, Math.min(1.03, scale));
    const minY = 12 + (ghostHeight * clampedScale) / 2 - startCy;
    const y = Math.max(minY, rawY);
    const tilt = -2.8 * Math.sin(Math.PI * p);
    const opacity = t < 0.82 ? 1 - t * 0.1 : Math.max(0, 0.92 * (1 - (t - 0.82) / 0.18));
    keyframes.push({
      offset: t,
      transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${clampedScale.toFixed(3)}) rotate(${tilt.toFixed(2)}deg)`,
      opacity: Number(opacity.toFixed(3)),
    });
  }

  const flightAnimation = ghost.animate(keyframes, {
    duration: 480,
    easing: "linear",
    fill: "forwards",
  });
  const cleanup = () => {
    ghost.remove();
  };
  flightAnimation.addEventListener("finish", cleanup, { once: true });
  flightAnimation.addEventListener("cancel", cleanup, { once: true });

  const iconEl = targetTabEl.querySelector("[data-reading-chain-tab-icon]");
  if (iconEl && typeof iconEl.animate === "function") {
    iconEl.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(0.76)", offset: 0.25 },
        { transform: "scale(1.26)", offset: 0.6 },
        { transform: "scale(0.96)", offset: 0.82 },
        { transform: "scale(1)" },
      ],
      {
        delay: 350,
        duration: 320,
        easing: "cubic-bezier(0.34, 1.56, 0.64, 1)",
      },
    );
  }

  if (panelEl && typeof panelEl.animate === "function") {
    panelEl.animate(
      [
        { opacity: 0, transform: "translate3d(0, -14px, 0) scale(0.97)" },
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
      ],
      {
        delay: 240,
        duration: 280,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "backwards",
      },
    );
  }

  const ripple = doc.createElement("span");
  ripple.setAttribute("aria-hidden", "true");
  ripple.className = "pointer-events-none fixed z-[199] rounded-full border-2 border-primary/90";
  const rippleSize = 20;
  ripple.style.left = `${endCx - rippleSize / 2}px`;
  ripple.style.top = `${endCy - rippleSize / 2}px`;
  ripple.style.width = `${rippleSize}px`;
  ripple.style.height = `${rippleSize}px`;
  ripple.style.opacity = "0";
  doc.body.append(ripple);
  const rippleAnimation = ripple.animate(
    [
      { transform: "scale(0.45)", opacity: 0.9 },
      { transform: "scale(2.1)", opacity: 0 },
    ],
    {
      delay: 350,
      duration: 340,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    },
  );
  const cleanupRipple = () => {
    ripple.remove();
  };
  rippleAnimation.addEventListener("finish", cleanupRipple, { once: true });
  rippleAnimation.addEventListener("cancel", cleanupRipple, { once: true });
}
