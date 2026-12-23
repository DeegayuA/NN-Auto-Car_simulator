# Development log

Fourteen early commit messages were terse ("." or "update"). On 23 December 2026
they were reworded to say what each commit changed. Only the messages changed:
every commit keeps its files and its date.

Rewording gives a commit a new ID. The original history is kept under the tag
[`original-history`](https://github.com/DeegayuA/NN-Auto-Car_simulator/tree/original-history),
so the IDs cited in the final report (`58119fb` and `43084e8`) still resolve.
The table maps each original ID and message to the message used now.

| Date | Original ID | Original message | Message now |
|---|---|---|---|
| 2026-03-31 | `61f6916` | Add neural autonomous car simulation | unchanged |
| 2026-05-01 | `f700022` | Add dashboard, auto-evolution & visual updates | unchanged |
| 2026-05-01 | `d998d8c` | Add routefinder and improve AI training | unchanged |
| 2026-05-01 | `7d9bfe7` | . | Check collisions only against road borders near the lead car |
| 2026-05-01 | `43084e8` | Strict navScore use; eliminate reversing | unchanged |
| 2026-08-14 | `85ebddc` | repair  and new report update | Repair route scoring; add experiment harness, figures and report generator |
| 2026-08-14 | `78fe73e` | . | Rewrite README and move report sources to temp_report/ |
| 2026-08-17 | `24674a4` | . | Rename screenshots in imgs/ to descriptive names |
| 2026-11-28 | `58119fb` | new update | Rewrite the simulator as v3 with a test suite and the v3 experiments |
| 2026-11-29 | `c1447b0` | . | Add exploratory data analysis and the Milestone 2 report builder |
| 2026-11-29 | `56a74a1` | Add fastest-time routing and expressway-aware loading | unchanged |
| 2026-11-30 | `8dbd282` | milestone 2 things (2nd upload) | Add GA-G, EDA, transfer and failure sections, one-way routing and a tour |
| 2026-11-30 | `83573cb` | . | Bundle Sri Lanka expressways and make map downloads more reliable |
| 2026-11-30 | `dceccb0` | . | Add a UI design layer with a brand lockup and sliding tab indicator |
| 2026-11-30 | `fc39d9b` | update | Move the overview map top right and fit the sidebar to its content |
| 2026-11-30 | `0c7e89f` | update | Add route progress to the HUD and refresh the report screenshots |
| 2026-11-30 | `b477b53` | update | Add Start fresh, an About section and retries for PDF builds |
| 2026-11-30 | `a9e0e8c` | . | Add the run-endings chart image and a new LiDAR screenshot |
| 2026-12-01 | `b1bf040` | . | Add the run-endings figure to the report and rebuild the PDFs |
| 2026-12-23 | `bc872ed` | Finalize capstone report | unchanged |
| 2026-12-23 | `6264423` | Add final demo video and report links | unchanged |

Notes on two commits the report refers to:

- `43084e8` is the v2.1 state submitted in May 2026 and analysed in Section 9.9 of the report.
- `58119fb` is the commit the v3 results were produced on top of (Appendix A).
