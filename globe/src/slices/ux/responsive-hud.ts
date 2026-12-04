export interface ViewportRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ResponsiveHudLayoutResult {
  readonly rects: readonly ViewportRect[];
  readonly dockVisible: boolean;
  readonly universalAxiomsAccessible: boolean;
  readonly dockHorizontalClearancePx: number | null;
  readonly overlapCount: number;
  readonly horizontalOverflowPx: number;
  readonly verticalOverflowPx: number;
}

export function rectsOverlap(a: ViewportRect, b: ViewportRect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return false;
  }
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function countPairwiseOverlaps(rects: readonly ViewportRect[]): number {
  let overlaps = 0;
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      if (rectsOverlap(rects[i]!, rects[j]!)) {
        overlaps += 1;
      }
    }
  }
  return overlaps;
}

function computeHorizontalOverflow(rects: readonly ViewportRect[], viewportWidth: number): number {
  let maxOverflow = 0;
  for (const r of rects) {
    if (r.x < 0) {
      maxOverflow = Math.max(maxOverflow, -r.x);
    }
    const rightOverflow = r.x + r.width - viewportWidth;
    if (rightOverflow > maxOverflow) {
      maxOverflow = rightOverflow;
    }
  }
  return maxOverflow;
}

function computeVerticalOverflow(rects: readonly ViewportRect[], viewportHeight: number): number {
  let maxOverflow = 0;
  for (const r of rects) {
    if (r.y < 0) {
      maxOverflow = Math.max(maxOverflow, -r.y);
    }
    const bottomOverflow = r.y + r.height - viewportHeight;
    if (bottomOverflow > maxOverflow) {
      maxOverflow = bottomOverflow;
    }
  }
  return maxOverflow;
}

/**
 * Computes zero-overlap responsive HUD bounding rectangles across desktop (1440x900),
 * narrow desktop (1040x900), landscape mobile (844x390), and portrait mobile (390x844)
 * viewports (REQ-PG-UX-001, DEF-PG-11):
 * - Top mode pill always fits strictly within viewport width with zero horizontal overflow.
 * - Bottom 4D dock hides automatically whenever the Teleop Cockpit is open and maintains
 *   >= 24 px horizontal clearance from bottom corner controls when visible.
 * - Mobile utility bar exposes the Universal Axioms trigger without overlapping the compact
 *   zoom badge, and the imagery date popover opens above the utility bar within viewport bounds.
 * - Overflow is reported honestly against the caller's real viewport dimensions.
 */
export function computeResponsiveHudLayout(
  viewportWidth: number,
  viewportHeight: number,
  teleopOpen: boolean,
  datePopoverOpen = false,
): ResponsiveHudLayoutResult {
  const safeW = Number.isFinite(viewportWidth) ? Math.max(320, Math.floor(viewportWidth)) : 320;
  const actualW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.floor(viewportWidth) : safeW;
  const isMobile = safeW < 640;
  const minLayoutH = isMobile ? 200 : 260;
  const safeH = Number.isFinite(viewportHeight) ? Math.max(minLayoutH, Math.floor(viewportHeight)) : 480;
  const actualH = Number.isFinite(viewportHeight) && viewportHeight > 0 ? Math.floor(viewportHeight) : safeH;
  const isTeleopOpen = teleopOpen === true;
  const isDatePopoverOpen = datePopoverOpen === true;
  const rects: ViewportRect[] = [];

  if (isMobile) {
    const margin = 8;
    const pillHeight = 40;
    const barHeight = 48;
    const zoomWidth = 64;
    const gap = 8;

    rects.push({
      id: "top-mode-pill",
      x: margin,
      y: margin,
      width: safeW - margin * 2,
      height: pillHeight,
    });

    const bottomY = safeH - barHeight - margin;
    const utilityWidth = safeW - margin * 2 - zoomWidth - gap;
    rects.push({
      id: "mobile-utility-bar",
      x: margin,
      y: bottomY,
      width: utilityWidth,
      height: barHeight,
    });
    rects.push({
      id: "compact-zoom-badge",
      x: safeW - margin - zoomWidth,
      y: bottomY,
      width: zoomWidth,
      height: barHeight,
    });

    const contentTop = margin + pillHeight + gap;
    const contentAvailH = Math.max(60, bottomY - gap - contentTop);

    if (isDatePopoverOpen) {
      const popHeight = Math.min(180, contentAvailH);
      rects.push({
        id: "imagery-date-popover",
        x: margin,
        y: bottomY - gap - popHeight,
        width: Math.min(280, safeW - margin * 2),
        height: popHeight,
      });
    } else if (isTeleopOpen) {
      const panelHeight = Math.min(340, contentAvailH);
      rects.push({
        id: "teleop-cockpit",
        x: margin,
        y: bottomY - gap - panelHeight,
        width: safeW - margin * 2,
        height: panelHeight,
      });
    }

    return {
      rects,
      dockVisible: false,
      universalAxiomsAccessible: true,
      dockHorizontalClearancePx: null,
      overlapCount: countPairwiseOverlaps(rects),
      horizontalOverflowPx: computeHorizontalOverflow(rects, actualW),
      verticalOverflowPx: computeVerticalOverflow(rects, actualH),
    };
  }

  // Desktop, narrow-desktop, and landscape layout (>= 640 px, incl. 844x390, 1040x900, 1440x900)
  const margin = 12;
  const topHeight = 40;
  const headerWidth = Math.min(180, Math.floor(safeW * 0.18));
  const rightCtrlWidth = Math.min(180, Math.floor(safeW * 0.18));
  const topGap = 16;
  const maxPillWidth = Math.max(160, safeW - margin * 2 - headerWidth - rightCtrlWidth - topGap * 2);
  const pillWidth = Math.min(460, maxPillWidth);
  const pillX = Math.floor((safeW - pillWidth) / 2);

  rects.push({ id: "header-brand", x: margin, y: margin, width: headerWidth, height: topHeight });
  rects.push({ id: "top-mode-pill", x: pillX, y: margin, width: pillWidth, height: topHeight });
  rects.push({
    id: "top-right-controls",
    x: safeW - margin - rightCtrlWidth,
    y: margin,
    width: rightCtrlWidth,
    height: topHeight,
  });

  const cornerHeight = 40;
  const cornerY = safeH - margin - cornerHeight;
  const bottomLeftWidth = 136;
  const zoomWidth = 112;

  rects.push({
    id: "bottom-left-axioms-control",
    x: margin,
    y: cornerY,
    width: bottomLeftWidth,
    height: cornerHeight,
  });
  rects.push({
    id: "zoom-badge",
    x: safeW - margin - zoomWidth,
    y: cornerY,
    width: zoomWidth,
    height: cornerHeight,
  });

  const minClearance = 24;
  const leftBound = margin + bottomLeftWidth + minClearance;
  const rightBound = safeW - margin - zoomWidth - minClearance;
  const availableDockSpan = rightBound - leftBound;
  let dockVisible = false;
  let dockClearance: number | null = null;
  let dockTopY = cornerY;

  if (!isTeleopOpen && availableDockSpan >= 200) {
    const dockWidth = Math.min(560, availableDockSpan);
    const dockHeight = 48;
    const dockX = Math.floor((leftBound + rightBound - dockWidth) / 2);
    const dockY = safeH - margin - dockHeight;
    dockTopY = dockY;
    rects.push({
      id: "epistemic-4d-dock",
      x: dockX,
      y: dockY,
      width: dockWidth,
      height: dockHeight,
    });
    dockVisible = true;
    const leftGap = dockX - (margin + bottomLeftWidth);
    const rightGap = safeW - margin - zoomWidth - (dockX + dockWidth);
    dockClearance = Math.min(leftGap, rightGap);
  }

  let teleopPanelWidth = 0;
  if (isTeleopOpen) {
    teleopPanelWidth = Math.min(320, Math.floor(safeW * 0.35));
    const panelTop = margin + topHeight + 12;
    const availH = Math.max(60, cornerY - 12 - panelTop);
    const panelHeight = Math.min(440, availH);
    rects.push({
      id: "teleop-cockpit",
      x: safeW - margin - teleopPanelWidth,
      y: panelTop,
      width: teleopPanelWidth,
      height: panelHeight,
    });
  }

  if (isDatePopoverOpen) {
    const popoverBottomLimit = Math.min(cornerY, dockTopY) - 12;
    const popoverTopLimit = margin + topHeight + 12;
    const maxPopWidth = safeW - margin * 2 - (isTeleopOpen ? teleopPanelWidth + 12 : 0);
    const popWidth = Math.max(160, Math.min(260, maxPopWidth));
    const popHeight = Math.min(188, Math.max(60, popoverBottomLimit - popoverTopLimit));
    rects.push({
      id: "imagery-date-popover",
      x: margin,
      y: popoverBottomLimit - popHeight,
      width: popWidth,
      height: popHeight,
    });
  }

  return {
    rects,
    dockVisible,
    universalAxiomsAccessible: true,
    dockHorizontalClearancePx: dockClearance,
    overlapCount: countPairwiseOverlaps(rects),
    horizontalOverflowPx: computeHorizontalOverflow(rects, actualW),
    verticalOverflowPx: computeVerticalOverflow(rects, actualH),
  };
}
