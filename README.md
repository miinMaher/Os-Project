# Online Order Fulfillment Scheduler

**E-Commerce Dispatch CPU Scheduling Simulator · Built by the Infinity OS Team (`v1.0`)**

A zero-dependency, single-file interactive dashboard that models **OS CPU scheduling algorithms** as an e-commerce order fulfillment pipeline. Place orders with custom packing times and watch **FCFS**, **SJF Non-Preemptive**, and **SJF Preemptive (SRTF)** compete side-by-side in real time with live queues, Gantt timelines, efficiency rankings, and interactive comparison graphs.

---

## Overview

In operating systems, scheduling algorithms decide which ready process receives the CPU next and whether a running process can be interrupted. This simulator maps those exact concepts to an online store's dispatch center:

| OS Concept | E-Commerce Equivalent |
| :--- | :--- |
| Process / Job | Incoming Order (`#001`, `#002`, ...) |
| Arrival Time | Checkout Time (`t` when the order is placed) |
| CPU Burst Time | Prep / Packing Time (seconds) |
| CPU Core | Fulfillment Packing Station |
| Context Switch / Preemption | Interrupting an active order for a shorter incoming order (SRTF) |

All three scheduling engines run simultaneously on identical copies of every placed order, making performance differences immediately visible.

---

## Scheduling Algorithms Compared

| Algorithm | Code Label | Mode | Selection Rule | Chart / Station Color | Ring Color |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **First-Come, First-Served** | `FCFS` | Non-Preemptive | Earliest checkout time (tie-broken by insertion sequence) | Blue (`#2563eb`) | Blue (`#1d4ed8`) |
| **Shortest Job First** | `SJF-NP` | Non-Preemptive | Shortest total packing time (tie-broken by arrival, sequence) | Navy (`#0f172a`) | Amber (`#f59e0b`) |
| **Shortest Remaining Time First** | `SJF-P` | Preemptive | Shortest remaining packing time; interrupts active order if a new order is strictly shorter | Green (`#16a34a`, dashed line on graphs) | Emerald (`#10b981`) |

---

## Key Features

- **Live Order Injection & Serialized IDs:** Add orders before or during simulation (packing time $> 0$, step `0.1` sec). Orders receive automatic IDs (`#001`, `#002`, ...) that persist until **Reset**.
- **Playback Controls & Speed Presets:** Full **Start**, **Pause**, **Resume**, and **Reset** controls with adjustable simulation speeds (`0.5×`, `1×`, `2×`, `4×`, and `8×`).
- **Independent Live Wall-Clock Timer:** Displays elapsed time in `MM:SS.cc` format using integer centiseconds (preventing `00:60.00` rollover). Decoupled from simulation completion via `state.liveTimerState`, it keeps running continuously from **Start** until you press **Pause** or **Reset**—even after all queued orders finish.
- **Performance (WT) Winner Identification:**
  - Concentric SVG rings (`SJF-NP` outer, `SJF-P` middle, `FCFS` inner) visualizing wait efficiency.
  - Automatic winner spotlight that highlights the winning ring(s) and dims non-winning rings.
  - Header winner badge, center ring winner pill, and a ranked leaderboard (`#1`, `#2`, `#3`) with tie detection, efficiency percentages, Average WT, and progress bars.
- **Scrollable Comparison Graphs & Instant Tooltips:**
  - Side-by-side **Waiting Time (WT)** and **Turnaround Time (TAT)** SVG line charts with fixed height (`240px`), pinned sticky Y-axis (`48px`), and minimum spacing (`54px` per order) so graphs scroll horizontally instead of shrinking when many orders are added.
  - Scroll-position preservation during live updates (auto-follows the newest orders when scrolled near the right edge).
  - Render-signature caching to prevent redundant DOM redraws during `40 ms` ticks.
  - Instant floating dark tooltip on hover or touch/tap showing the hovered order's exact WT or TAT, plus sibling algorithm values for easy comparison—with a vertical dashed guide line, dot halo, and highlighted X-axis Order ID.
  - Vertical micro-offsets (`-2.4px`, `0px`, `+2.4px`) and distinct line styles keep overlapping points distinguishable.
- **Active Fulfillment Stations:** Live progress cards for each algorithm displaying the currently packing order, burst time, remaining time, animated progress bar, and the next 3 waiting orders.
- **Execution Timelines (Gantt Charts):** Live horizontally scrollable timelines showing order blocks and `IDLE` periods with start–end timestamps and preserved scroll position. Sticky on desktop so timelines stay visible while browsing the results table.
- **Tabbed Queue & Results Table:** Switch between `FCFS`, `SJF Non-Preemptive`, and `SJF Preemptive` views with summary KPI cards (highlighting `★ Best`) and complete per-order metrics (`Waiting`, `Packing`, `Completed` status badges).
- **Infinity OS Branding:** Custom inline SVG squircle infinity-CPU logo mark, matching browser favicon, `3px` top gradient accent bar, live pulsing status indicator, subtle watermark in the timer card, and branded team footer (`v1.0`).
- **Responsive Full-Width Layout:** Paired 2-column grid with minimal outer margins on desktop, collapsing cleanly at `1024px` (single-column cards, non-sticky timelines) and `768px` (stacked header lockup and compact order form).

---

## Dashboard Layout

1. **Row 1 — Control Center & Live Timer:** Simulation playback buttons, speed selector, incoming order form, and independent live wall-clock timer card.
2. **Row 2 — Performance (WT) & Active Fulfillment Stations:** Concentric efficiency ring with ranked winner leaderboard beside live packing progress cards for all three engines.
3. **Row 3 — Comparison Graphs (WT & TAT):** Full-width card housing the **Waiting Time (WT)** and **Turnaround Time (TAT)** scrollable SVG line charts side-by-side.
4. **Row 4 — Execution Timelines & Results Table:** Sticky Gantt timelines paired with the algorithm-tabbed order queue and metrics table.

---

## Getting Started

Because the app is completely self-contained, no installation is needed.

### Option 1: Open Directly
Double-click `index.html` (or drag it into any modern desktop or mobile browser such as Chrome, Edge, Firefox, or Safari).

### Option 2: Run via a Local Static Server
```bash
# Python 3
python -m http.server 8000

# Node.js (npx)
npx serve .
```
Then visit `http://localhost:8000`.

---

## Usage Guide

1. **Place Orders:** Enter a packing/burst time (in seconds, e.g., `8`, `5`, `3`, `2`) and click **Place Order**. Each order is added simultaneously to FCFS, SJF-NP, and SJF-P.
2. **Start the Simulation:** Click **▶ Start Simulation**. Adjust playback speed anytime using the dropdown (`0.5×`–`8×`).
3. **Add Live Orders While Running:** Submit additional orders mid-run to watch **SJF Preemptive (SRTF)** immediately preempt a longer active order when a strictly shorter one arrives. Adding an order after all previous orders have finished while the live timer is still running automatically resumes packing without resetting the timer.
4. **Inspect Results:**
   - Check the **Performance (WT)** ring and ranked leaderboard to identify the winning algorithm (including ties).
   - Hover (or tap on mobile) any point in the **WT** or **TAT** graph to view exact values for that order across all three algorithms.
   - Scroll horizontally inside the comparison graphs or Gantt timelines as order volume grows.
   - Switch tabs in **Live Fulfillment Queue & Results** to review per-order timestamps.
5. **Pause / Resume / Reset:** **Pause** freezes both the simulation and live timer; **Resume** continues both; **Reset** clears all orders, resets `state.time` and the live timer to `00:00.00`, and restarts ID serialization at `#001`.

---

## Technical Details & Customization

All logic resides in a strict-mode IIFE inside `index.html`:

| Constant / Setting | Default | Purpose |
| :--- | :--- | :--- |
| `EPSILON` | `1e-8` | Floating-point tolerance for exact finish-time boundaries and tie checks |
| `ALGO_META` | `fcfs`, `sjfNp`, `sjfP` | Display names, short labels, and line/station colors |
| `RING_CONFIG` | `302`, `427`, `553` | SVG circle IDs, circumferences, colors, and winner badge tints |
| `CHART_SERIES_STYLE` | Width/dash/offset | Stroke width, dashed pattern (`5,3` for SJF-P), dot radius, overlap offset |
| Tick interval | `40 ms` | `setInterval` loop updating elapsed wall time via `performance.now()` |
| Chart horizontal step | `54 px` | Minimum spacing per order before enabling horizontal scrolling |
| Tooltip hit radius | `42 px` / `56 px` | Nearest-point detection radius for mouse/pen vs. touch input |

---

## Team

Designed & built by the **Infinity OS** Systems Team.
