# ChronoTab Engine

A multi-tab browser history and state-management engine built with vanilla JavaScript, featuring a branching **Undo-Tree** history model, an **LRU Tab Memory Manager**, **Time-Travel Audit Debugging**, and **Automated Invariant Verification**.

---

## Core Architecture & Engineering Highlights

### 1. N-ary Undo-Tree History (Non-Destructive Branching)
- Instead of permanently discarding forward history when a user steps back and visits a new URL, each tab maintains a **Directed Acyclic Tree** of `HistoryNode` objects (`id`, `url`, `title`, `parentId`, `childrenIds[]`).
- Standard `Back` and `Forward` navigation traverses the active path in **O(1)** time, while branching creates a sibling node so alternate browsing paths remain inspectable and restorable.

### 2. LRU Tab Memory Manager
- Simulates browser RAM management by enforcing a strict limit of **3 `ACTIVE` tabs** in memory.
- Opening or focusing a 4th tab automatically transitions the least-recently-used unpinned tab to `SLEEPING (Discarded)` and hydrates it back to `ACTIVE` on focus. Pinned tabs are protected from eviction.

### 3. Time-Travel Audit Log & Persistence
- Every state mutation records an immutable deep-cloned snapshot (`tabs`, `activeTabIndex`, `closedStack`) in the **Action Audit Log**.
- Clicking any historical log entry restores the entire multi-tab engine to that exact point in time.
- Full session state persists automatically via `localStorage` with `try/catch` corruption recovery, alongside one-click JSON audit log export.

### 4. Automated Self-Consistency Invariants & Fault Injection
After every operation, the engine executes **5 formal assertions**:
1. `tabs[]` array is non-empty.
2. `activeTabIndex` is strictly within `[0, tabs.length - 1]`.
3. Every tab's `HEAD` pointer resolves to a valid `HistoryNode`.
4. All parent-child tree links are consistent and strictly **acyclic**.
5. Active tab count respects the LRU memory cap (`<= 3` unpinned active tabs) and the focused tab is `ACTIVE`.

Includes a **Simulate Corruption** fault-injector to deliberately break pointer invariants and demonstrate live error detection and **Auto-Repair** recovery.

---

## Time & Space Complexity

| Operation | Time Complexity | Notes |
| :--- | :--- | :--- |
| `Visit URL` | O(1) | Appends child node to active `HEAD` and updates pointer |
| `Back` / `Forward` | O(1) | Moves `HEAD` pointer via `parentId` / active child reference |
| `Switch Tab` | O(1) | Updates `activeTabIndex` and LRU timestamp |
| `LRU Eviction Check` | O(T) | Scans active unpinned tabs (T = open tabs) |
| `Invariant & Cycle Check` | O(V + T) | Validates all tab pointers and acyclic ancestor paths |
| **Space Complexity** | O(V + S) | V = total `HistoryNode` entries, S = audit log snapshots |

---

## Project Structure

```text
chronotab-engine/
├── index.html      # DevTools-inspired semantic layout & inspector panels
├── styles.css      # Neo-Brutalist tactile UI styling
├── engine.js       # Undo-Tree, LRU Cache, Invariant Checker & Time-Travel state engine
└── README.md       # Architecture & complexity documentation
```

## Running Locally
No build step or external dependencies required—open `index.html` directly in any modern browser.
