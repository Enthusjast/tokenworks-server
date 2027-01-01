# Session tree

Nests native subagent sessions under their parent in the sidebar workspace session list.

- Only top-level workspace sessions stay as list rows; subagent children are found from the
  Host session list and the `subagentCatalog` projection, then nested by `parentId`.
- The chevron after the project name toggles the whole tree. Branch lines connect visible descendants. The current subagent stays highlighted.
- Project names line up with session titles: the project name is smaller and grey, session titles keep the normal size and the primary colour, both following the theme variables in light and dark mode.
- Session rows keep status, archive, pin and right-click actions. Stars and overflow buttons are hidden.
- Rows that have children show an expand button at the front and can be collapsed on their own; rows without children keep the same blank slot so titles stay aligned. The ancestor chain of the session you are viewing always stays expanded. Collapsing keeps the children in the page and only animates their height, so content below does not jump.
- Child rows reuse the original session row (status dots, hover card, menu, opening).
  They do not participate in sidebar drag reorder or watermark counts.

This plugin replaces the client entry of `@deepseek-ai/dsh-client-ui-workspace` 0.3.0-rc.5
(see the `ui-workspace` disable patch in `edition/distribution.json`). The base is the
TokenWorks-patched workspace client, so the P20 draft and subagent filtering logic remains.
**A base upgrade or official ui-workspace change requires regenerating and re-accepting this plugin.**

Known limits: search and the flat view still list top-level sessions only; subagent rows
do not participate in pin/archive/drag reorder; no organization hierarchy is included.
This is a feasibility adaptation, not final release quality.
