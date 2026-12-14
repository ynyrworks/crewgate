# crewgate 使用指南

[English](GUIDE.md)

[README](../README.zh-TW.md) 背後的細節。第一次看請從 README 開始。

## 你會得到什麼

**分工**
- 每件任務都有六段式任務書（目標、範圍、不可退化、機器影響、驗收、脈絡），缺段落 CLI 直接拒收。
- 每件任務一個 git worktree 與分支，以及任務狀態機：`created -> dispatched -> returned -> (reviewing) -> accepted -> merged`；退回達到上限後，統籌改為自己接手。
- 實作者可以是 Claude 子代理，也可以是 Codex CLI（`crew task run --engine codex`，實驗性）。

**審查**
- 三段式流程：找出（審查員）、過濾（決定性、不用模型）、反駁（反駁員試著推翻剩下的發現）。
- 駁回清單：`crew review dismiss` 只隱藏那一處發現（`--scope once`，預設）；`--scope always` 會讓這個型態在之後的任務也維持駁回。
- 驗收時的審查規則：`crew task accept` 會拒絕沒審查過、或被退回後沒再審查的任務。改動很小或只有文件時，統籌說明自己讀了什麼就能通過（`review.enforce`）。

**安全**
- 推送、PR、合併、遠端主機、大型任務、安裝下載都有關卡，可設為 `auto`、`ask` 或 `never`；沒有核准時怎麼處理由 `gates.enforce` 決定：`remind`（提醒）、`confirm`（讓 Claude Code 問你）或 `block`（擋下），見下方「關卡」。你自己的話只要引用（`--quote`）就算核准，已核准的計畫涵蓋其已驗收任務的本機合併（`gates.plan_covers_merge`）；推送每次都要問。
- 統籌自己動手改程式時，編輯守門會提醒或擋下；不帶範圍就讀超大檔案時也會提醒。
- 金鑰、憑證與 IP 位址會先遮蔽再儲存；實作者的界線寫進 agent 檔。
- 只在本機：看板只綁定 `127.0.0.1`，沒有遙測，hook 與看板不會呼叫模型，只有一個可關閉的更新檢查。

**可見度**
- 本機看板的頁面：總覽、專案、工作階段（Claude 與 Codex 的即時工作階段併在同一棵樹）、含搜尋的單一工作階段時間軸、歷史（最多回溯 90 天）、用量（token 與估算費用）、設定（由設定結構產生的表單），以及更新橫幅。支援英文與繁體中文。像素風的辦公室頁面是[選用的附加元件](#選用辦公室畫面)。
- 派工、交回、push、merge 與工作階段摘要都由 hook 記錄，你不用手動記任何東西。

**學習**
- 審查與退回中得到的經驗會被收集起來，只有你點頭才會升格成 `CLAUDE.md` 裡的規則。

## 和直接在 CLAUDE.md 寫規則有什麼不同

只靠文字規則來分工，常常一再出現同樣的問題：統籌自己寫程式、跳過審查；看板過時或漏記；任務書沒有邊界；
審查員的瑣碎意見淹沒真正的問題；背景工作做完卻沒人發現；統籌把上下文耗在大檔案上；規則寫在一大段文字裡，寫了就被忘記。
crewgate 把這些都變成強制或自動記錄的機制：缺段落就拒收的任務書、改程式與讀大檔的提醒、由 hook 事件記錄的狀態、
經過過濾的審查流程、尚未審查或仍在背景執行時的收尾提醒，以及只有你點頭才會升格成規則的經驗。
模型仍然是被「要求」照流程走；crewgate 做的是，一旦沒照做，你看得到。

現況：實驗性的部分都在出現的地方標示出來：Codex 支援和選用的辦公室附加元件。已知問題列在[路線圖](ROADMAP.md)。
沒有任何執行期相依套件，需要 Node.js 18 以上，Windows、macOS、Linux 都能用。唯一的對外連線是看板選用的更新檢查
（一天向 GitHub 一次，見「隱私與安全」，可用 `updates.check` 關閉）。

## 運作方式

```mermaid
flowchart TD
    U["你提出要求"] --> S{"工作大小，你可以改"}
    S -- "小修" --> T
    S -- "一個問題" --> INV["調查任務：唯讀，<br/>調查員交回報告"]
    INV --> IA["驗收：不做範圍檢查，<br/>不套審查規則"]
    S -- "中型或大型" --> Q["/crewgate:plan 只問程式碼查不到的事"]
    Q --> D["草稿計畫，放在 .crew/plans：<br/>目標、不做什麼、完成條件、步驟"]
    D -. "大型，依 plan.review" .-> PR["計畫審查：批評和反駁<br/>變成提議中的步驟"]
    PR -.-> D
    D --> F{{"檢查 plan_final：<br/>只有你的回覆能定版"}}
    F -- "還沒" --> Q
    F -- "核准" --> T["crew task create：<br/>拒絕不完整的任務書"]
    T --> DC{{"worker 開工前檢查：<br/>計畫不是草稿、worker 上限、CPU 低於 85%"}}
    DC --> W["worker 在自己的 worktree：<br/>跑專案的檢查、commit、絕不推送"]
    W --> R1["審查員寫出附證據的發現"]
    R1 --> R2["過濾，不用模型：已駁回、只憑推論、信心太低"]
    R2 --> R3["反駁員試著推翻剩下的發現"]
    R3 --> A{"你看到留下來的問題"}
    A -- "退回" --> W
    A -- "接受" --> RV{{"檢查審查規則：<br/>審查過，修正也再審查"}}
    RV --> SC{{"檢查範圍：<br/>改動檔案對照 --allow、--deny"}}
    SC --> GM{{"推送關卡：每次都要你回覆；<br/>合併：你的回覆或已核准的計畫"}}
    GM --> REC["合併、發佈紀錄、推送"]
    X1["在已定版計畫上新增步驟"] -.-> DQ
    X2["已定版計畫的內容<br/>和你核准時對不上"] -.-> DQ
    X3["有已定版計畫時，任務沒掛計畫"] -.-> DQ
    SC -. "有範圍外的檔案" .-> DQ
    DQ{{"檢查 plan_drift：這件事要怎麼處理？"}}
    DQ -- "add 或 goal" --> T
    DQ -- "new" --> Q
    DQ -- "drop 或 defer" --> Z["寫進計畫或待辦"]
```

六角形是程式會擋下工作的地方，虛線是工作可能偏離計畫的路徑。

```mermaid
flowchart LR
    subgraph session["Claude Code 工作階段"]
        O["統籌：主工作階段，<br/>規劃和分派"]
        W2["worker：自己的 worktree"]
        V["審查員和反駁員：唯讀"]
        IV["調查員：唯讀"]
        O --> W2
        O --> V
        O --> IV
    end
    H["Hook：同一支腳本，<br/>看得到每次工具呼叫"]
    C["crew CLI：任務、計畫、<br/>關卡、審查"]
    subgraph repo["你的儲存庫"]
        CF[".claude/crew.json"]
        PL[".crew/plans/*.md"]
        BR["分支和 worktree"]
    end
    subgraph home["~/.crewgate/projects/&lt;id&gt;"]
        EV["events.jsonl"]
        TS["任務"]
        PR2["計畫紀錄"]
    end
    B["看板，127.0.0.1"]
    session -- "工具呼叫" --> H
    session -- "執行" --> C
    H -- "拒絕、提醒、記錄" --> session
    H --> EV
    C --> PL
    C --> TS
    C --> PR2
    C --> EV
    CF --> H
    CF --> C
    W2 --> BR
    home --> B
    PL --> B
```

**角色。** 統籌負責規劃、寫任務書、派工、審查與合併，自己不實作。實作者在 worktree 裡完成一件任務，跑專案的檢查、
commit，絕不 push。審查員讀 diff、任務書與 `.crew/REVIEW.md`，回傳附證據的結構化發現。反駁員試著推翻每一筆倖存的發現。調查員以唯讀方式回答一個問題並交回報告，不改任何專案檔案。
每個角色在設定檔裡都有自己的 `engine` 與 `model`。

**任務流程。** `created -> dispatched -> returned -> (reviewing) -> accepted -> merged`。退回會讓任務回到
`dispatched`。退回次數達到 `max_returns_before_takeover`（預設 2）後，CLI 會拒絕再退回，並提示統籌自己接手。

**審查流程。**
1. *找出*：審查員寫出原始發現（類別、嚴重度、`file:line`、證據、驗證方式、信心）。
2. *過濾*（決定性、不用模型）：濾掉符合「已駁回清單」的、只憑推論的、信心太低的，以及超過上限的瑣碎意見；
   理論上的競態等型態會降為瑣碎意見。
3. *反駁*：反駁員試著推翻剩下的發現。你只會看到判定為成立或不確定的。

**驗收時的審查規則（0.26）。** `crew task accept` 會拒絕「被退回後沒有更晚的定案審查輪次」的任務，也拒絕完全沒有定案輪次的任務；除非改動很小（`review.small_fix_lines`，預設 20 行）或只有文件（`review.docs_globs`），且統籌說明自己讀了什麼：`--read-by-orchestrator "<讀了什麼>"`。要退回舊行為有兩條路：把 `review.enforce` 設成 `remind`（接受，但印出警告並記錄）或 `off`。被退回之後，`crew review run <task> --since-last-round` 只審修正的部分。

**調查任務（0.26）。** `crew task create --role investigate` 建立唯讀的任務，用來回答一個問題（根本原因、比較）。`crew-investigator` 代理人以報告回答（Answer、Evidence、Ruled out、Still unknown），不改專案檔案、不 commit；驗收時不做範圍檢查與審查規則，`crew task run` 會拒絕它。

**任務書。** 「機器影響」還要說明這次執行會在使用者畫面上出現什麼：一行 `Visible to the user: nothing`（或列出視窗、通知、音效、重開機提示、對真實系統設定的更動）。缺少時 `crew task create` 會警告。

**Hook。** 同一支腳本（`scripts/crew-hook.js`）處理 SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、
SubagentStart/Stop、Stop、PreCompact 與 SessionEnd。它們透過 `crew-task:` 標記把派出去的子代理對應到任務；統籌自己
改程式時提醒（或依設定直接擋下）；不帶範圍讀超大檔案時提醒；記錄 `git push`、`git merge` 與建立 PR，並對照核准關卡檢查；有已回報卻未審查的工作時提醒；
並在工作階段結束時寫下決定性的摘要。沒有用 `crew init` 登錄的專案，所有 hook 都是靜默的空操作。詳見
[plugins/crewgate/hooks/README.md](../plugins/crewgate/hooks/README.md)。

**看板。** `crew board start` 會啟動本機網頁：所有專案、依狀態排列的任務與退回次數、執行中的子代理、等你處理的事項、
工作流、紀錄、審查統計、經驗、交接、本機 Claude Code / Codex 工作階段即時清單與單一工作階段時間軸、可回溯 90 天的歷史頁、token 用量，以及由設定結構產生的設定頁。
支援英文與繁體中文。

完整的虛構示範流程請看 [examples/todo-cli/WALKTHROUGH.md](../examples/todo-cli/WALKTHROUGH.md)（英文）。

## 安裝

從 GitHub marketplace 安裝：

```
/plugin marketplace add ynyrworks/crewgate
/plugin install crewgate@crewgate
```

或是不安裝，直接用本機複本試用：

```
git clone https://github.com/ynyrworks/crewgate
claude --plugin-dir crewgate/plugins/crewgate
```

技能要加上外掛名稱來呼叫：`/crewgate:crew`。CLI 位於 `plugins/crewgate/bin/crew.js`；在 Claude Code 裡由技能代你呼叫，
在終端機則用 `node plugins/crewgate/bin/crew.js <指令>`。

這樣就裝好 crewgate 需要的一切。辦公室頁面是分開的，可以不裝：見[選用：辦公室畫面](#選用辦公室畫面)。

## 快速開始

1. 安裝外掛（見上方），在你的 git 專案裡開啟 Claude Code。
2. 執行 `/crewgate:crew init`。它會建立 `.claude/crew.json`、`.claude/agents/` 下的三個 agent 檔、
   `.crew/REVIEW.md` 與 `.crew/LESSONS.md`，並登錄專案。想要繁體中文輸出可加 `--lang zh-TW`。
   已存在的檔案不加 `--force` 絕不會被覆蓋。
3. 編輯 `.claude/crew.json`：設定 `checks`（例如 `["npm test"]`）以及要禁止的 `forbidden` 路徑或動作，
   然後 commit，讓團隊共用。
4. 交代工作：`/crewgate:crew 幫 add 指令加上 --due 選項，分工去做`。統籌會寫任務書、建立任務與 worktree，
   並派出實作者。派工由 hook 自動記錄，你不需要手動記任何東西。
5. 選用：請 Claude 啟動看板（`crew board start`），再開啟 `http://127.0.0.1:8781/`。
   想讓每個工作階段在看板沒執行時自動啟動，可在 `~/.crewgate/config.json` 把 `board.autostart` 設為 `true`（預設關閉）。
   看板若不見了，`crew board status` 與 `crew doctor` 會提示；`~/.crewgate/board.log` 會記下看板停止的原因（被強制終止的程序不會留下紀錄）。
6. 實作者回報後，統籌會跑審查流程、把倖存的發現給你看，決定退回或驗收，並在合併前先問你（`merge` 關卡預設是 `ask`）。

合併後，請在主工作目錄執行 `crew task merge`。當 git 確認分支已合併、且任務的 worktree 沒有任何變更時，它會移除該 worktree（不會刪分支）；否則保留並說明原因。`worktree.remove_on_merge: false` 則一律保留。`crew task clean` 會列出已合併與已取消任務的 worktree，加 `--apply` 移除可移除的。squash 或 rebase 合併不會被認定為已合併，這類 worktree 只會被列出。工作階段開始時會點出仍留有 worktree 的已結束任務，以及分支已合併的已驗收任務。教訓一律存在主工作目錄的 `.crew/LESSONS.md`。

**檢查殘留（唯讀）。** `crew doctor` 的專案檢查最後，會為磁碟上每個任務 worktree 列一行「任務工作樹」；`crew status --all` 則為每個已登記專案列一行。兩者都不會移除任何東西，也都不會在工作階段開始時執行。

- worktree 那一行會說明：可以移除（警告；`crew doctor` 會加上「尚未移除任何東西；執行 `crew task clean --apply`」），或保留並附原因（任務仍在進行中；有變更；分支未確認已合併；git 沒有把它列為 worktree；時限用完而未檢查）。
- 「accepted 但已合併」：任務仍是 `accepted`，但 git 顯示它的分支已合併進目前分支。該行會給出記錄合併的指令 `crew task merge <id> --note <commit>`；記錄合併後才能清理它的 worktree。
- 「未識別」：git 列出了一個此專案沒有任何任務建立的 worktree，doctor 不判斷它。
- 只有 `crew task clean --apply` 會移除 worktree，而且要在使用者同意之後才執行。
- `crew status [--all] [--timeout 秒數] [--json]` 每個專案印出：各狀態任務數、進行中的計畫（draft 或 final）、磁碟上殘留的任務 worktree，最後附總計與耗時。預設 5 秒後停止（可用 `--timeout` 或 `CREWGATE_STATUS_TIMEOUT` 調整）。「unreadable」（無法讀取）表示專案資料夾不存在、不是 git 儲存庫或讀取失敗，並附原因；「not checked」（未檢查）表示時限用完時還沒輪到該專案。不加 `--all` 時只顯示目前專案。

## 設定

專案設定在 `.claude/crew.json`（所有欄位都是選填）；全域設定（看板連接埠、用量單價、預設語言）在
`~/.crewgate/config.json`。完整的欄位對照表由程式自動產生：[docs/CONFIG.md](CONFIG.md)（含繁體中文說明）。
最常會動到的欄位：

| 欄位 | 用途 |
|---|---|
| `roles.<角色>.model` / `.engine` | 各角色使用的模型或外部引擎。 |
| `checks` | 實作者回報前必須執行的指令。 |
| `forbidden.paths`、`forbidden.actions` | 寫進實作者 agent 檔的禁止事項。 |
| `gates.*` | 推送、開 PR、合併、遠端主機、大型任務、安裝下載各自用 `auto`、`ask` 或 `never`。 |
| `gates.enforce`、`gates.require_user_turn` | 沒有核准的推送、PR、合併何時檢查（`remind`、`confirm`、`block`），以及核准是否需要使用者在 ask 之後送出訊息。見下方「關卡」。 |
| `limits.orchestrator_edit` | 統籌自己改程式時：`off`、`warn` 或 `block`。 |
| `limits.max_parallel_workers`、`limits.max_returns_before_takeover` | 同時實作者數與退回次數上限。 |
| `review.min_confidence`、`review.report_inference`、`review.nit_cap` | 過濾的嚴格程度。 |
| `review.enforce`、`review.small_fix_lines`、`review.docs_globs` | `crew task accept` 的審查規則：`block`（預設）、`remind` 或 `off`；多小算小修正；哪些檔案算文件。 |
| `lessons.promote_after_days`、`lessons.rules_cap` | 經驗何時成為候選、規則最多幾條。 |

修改程式裡的設定結構後，請執行 `node scripts/gen-config-docs.js` 重新產生對照表；已提交的檔案若過期，測試會失敗。

## 計畫

計畫是用來避免工作偏離原本要做的事。它記下目標，每個步驟都能拿來對照：新步驟對目標沒有幫助時，統籌者會被要求先提出來問你，
而不是直接併進去。你可以捨棄它、移到另一份計畫，或修改目標。

技術上，計畫是放在專案裡的 Markdown 步驟樹（`.crew/plans/<名稱>.md`）。葉節點連到 crewgate 任務，看板就能顯示整件工作做到哪裡，
檔案或任務一變動就自動更新。計畫可以長大，但過程看得見：每個節點都記錄來源（`plan`、`user`、`review`、`refute`、`implementation`、
`send-back`）與加入日期，計畫頁可以標出最近新增的節點。

中型和大型工作，統籌者會被要求先訪談你。它把未決的決定排成一棵樹，分輪提問：一則聊天訊息裡放所有前提已定的問題，每題編號並附上建議答案，你只回「好」就是採用建議。事實它自己查，只問會改變計畫、且程式碼查不到的事；沒有未走完的分支，或你說可以了，就停下來（這時未決的決定標成 assumed，和計畫一起給你看）。答案留在計畫檔裡。核准之前，會有一個唯讀的 subagent 以實作者的身分讀計畫，只有它找出的缺漏決定會再問你一輪。之後只有目標、範圍、限制或先前的答案變動時才再問。
從 0.22 起這由 `/crewgate:plan` 負責，用「幫我寫一個 X 的計劃」這類白話通常就能觸發，但是否觸發由模型判斷。新計畫是草稿，要有目標、不做什麼、完成條件和步驟。只有你的話能讓它定版：你的回覆，或你提出要求的那則訊息。這一個「好」也同時確認 assumed 的答案，並核准計畫中已驗收任務的本機合併（`gates.plan_covers_merge`）；推送和 PR 仍然每次都要問。任務掛在草稿計畫上時 worker 無法開工（`plan.enforce`：`block`、`remind` 或 `off`）。0.22 以前的計畫算舊版，不受影響。提問本身是給模型的指示，不是檢查。

從 0.23 起，工作偏離已定版的計畫時會停下來問一題，有五個答案：`add`、`goal`、`new`、`drop`、`defer`。會問的時機是：在已定版計畫上新增步驟、計畫內容和你核准時對不上、有已定版計畫時建立沒掛計畫的任務，以及驗收時有範圍外的檔案。同類提問在你的兩則訊息之間只問一次。無關的小修可以用 `crew task create --outside-plan "原因"`，不用回覆，但會計入次數。`crew plan drift-stats` 會列出數字。下列兩種不算偏離：把已核准的未完成步驟拆細，以及你用 `--quote` 給的指令。檔案都在範圍內、但方向錯了的工作抓不到，因為沒有模型判斷語意。

```
crew plan new 0-14 --title "0.14 計畫" --goal "這個版本必須達成的事"
crew plan add 0-14 "計畫樹與完成度檢視"
crew plan add 0-14 "檔案格式與 CLI" --under n1
crew task create --title "..." --brief-file brief.md --plan 0-14:n2   # 或：crew plan link 0-14 n2 <任務 id>
crew plan show 0-14
```

派工前可以先做計畫審查：審查者批評計畫、反駁者嘗試推翻每一點，留下來的變成掛在對應步驟底下的提議中 `[?]` 節點（`crew plan review run|filter|finalize`）。
你逐一接受或拒絕（`crew plan accept|reject`），只有接受的節點才計入進度；看板會列出等待決定的提議與可複製的指令。

程式碼審查發現真實問題、但這個任務不會修時，`crew review followup <任務> <發現 id> --done-when "..."` 會用同樣的方式提議：在任務步驟旁邊加一個 `[?]` 步驟，工作不會遺失，也不會悄悄把計畫撐大。對目標沒有幫助的工作可以用 `--plan <名稱>` 放到另一份計畫。

你也可以直接手改檔案（`- [ ] 步驟`、兩格縮排、`[x]` 完成、`[~]` 放棄）；CLI 會保留你的文字與順序，只補上 id。
細節見 [references/commands.md](../plugins/crewgate/skills/crew/references/commands.md#plans)。

## CLI 參考

所有指令、選項與檔案位置：[plugins/crewgate/skills/crew/references/commands.md](../plugins/crewgate/skills/crew/references/commands.md)。
指令群組：`init`、`doctor`、`project`、`task`、`plan`、`review`、`handoff`、`lesson`、`need`、`work`、`log`、`mr`、
`validate`、`board`、`update`、`import`。讀取類指令都支援 `--json`。

## 看板截圖

所有截圖都來自完全虛構的示範資料（`node scripts/demo-board.js`，再執行 `node scripts/screenshots.js <網址>`），沒有任何真實資料。淺色與深色會跟著系統主題。

**總覽：所有已登錄專案、任務數量、等你處理的事。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/overview-dark-zh-TW.png">
  <img alt="總覽：所有已登錄專案、任務數量、等你處理的事。" src="images/overview-light-zh-TW.png" width="100%">
</picture>

**專案：任務與審查統計、即時工作階段（統籌、worker、審查員）、工作流、日誌。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark-zh-TW.png">
  <img alt="專案：任務與審查統計、即時工作階段（統籌、worker、審查員）、工作流、日誌。" src="images/project-light-zh-TW.png" width="100%">
</picture>

**工作階段：Claude 與 Codex 併在同一棵樹，等你回覆的排最前面。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/sessions-dark-zh-TW.png">
  <img alt="工作階段：Claude 與 Codex 併在同一棵樹，等你回覆的排最前面。" src="images/sessions-light-zh-TW.png" width="100%">
</picture>

**歷史：超過 24 小時的工作階段，最多回溯 90 天，依日期分組並附同樣的統計；每一列都能點開它的時間軸。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/history-dark-zh-TW.png">
  <img alt="歷史：超過 24 小時的工作階段，依日期分組" src="images/history-light-zh-TW.png" width="100%">
</picture>

**用量：依模型與日期的 token 與估算費用。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/usage-dark-zh-TW.png">
  <img alt="用量：依模型與日期的 token 與估算費用。" src="images/usage-light-zh-TW.png" width="100%">
</picture>

**設定：每個選項都有說明。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/settings-dark-zh-TW.png">
  <img alt="設定：每個選項都有說明。" src="images/settings-light-zh-TW.png" width="100%">
</picture>

## 選用：辦公室畫面

辦公室頁面用像素風小辦公室呈現你的工作階段，好玩，也能一眼看個大概。crewgate 的任何功能都不依賴它，所以它是獨立的外掛，想用的人才安裝；沒裝就不會有辦公室分頁。

```
/plugin install crewgate-office@crewgate
```

它約佔 2 MB。裝好後重新整理看板頁面即可，看板不用重啟。在終端機則用 `claude plugin install crewgate-office@crewgate`。裝好之後，一鍵更新會一併更新它；萬一兩邊對不上，分頁會說明並顯示更新指令，看板其他部分照常運作。要移除時用 `/plugin uninstall crewgate-office@crewgate`。

**從 0.14 或更舊的版本升級：** 辦公室分頁會消失，安裝附加元件後才會回來。其他都不受影響。

透過 Codex 安裝屬實驗性，尚未驗證。本機複本會自動找到 `plugins/crewgate-office`。

**兩種畫面，每個專案一個房間。** 預設是像素畫面。**HD 畫面**是需要自己開啟的**測試版**，一次顯示一個房間，呈現 HD-2D 遊戲風格的微縮場景：像素角色與家具站在 3D 房間裡，有窗外灑入的陽光、閃爍的壁燈和微縮模型般的模糊。頭上的標記代表角色；舉手和紅色 `!` 代表正在等你回覆。一個房間最多顯示 8 個角色，等待中的優先，其餘留在下方清單。畫面最多每秒繪製 30 次，分頁隱藏時完全停止。

**像素畫面**同時顯示所有房間，全部由程式繪製。角色標記（耳麥、安全帽、眼鏡、角）代表角色，衣服顏色代表引擎。角色會照工作內容演出：讀檔拿著文件、搜尋拿放大鏡、編輯時快速打字、執行指令時顯示終端機與進度條、等你回覆時冒出 `!`。做完的子代理會拿著文件走向上層，閒置的工作階段到沙發休息，結束的會從門走出去。

按鈕可以切換兩種畫面，頁面會在瀏覽器記住你的選擇。瀏覽器不支援 WebGL，或 HD 畫面在你的機器上太慢時，頁面會改用像素畫面並說明原因。兩種畫面都能透過下方清單用鍵盤操作。

**HD 畫面的美術素材是 AI 生成的**（OpenAI 圖片生成，再處理成像素圖），並使用 [three.js](https://threejs.org)，只有顯示該畫面時才載入。細節與限制見 [plugins/crewgate-office/ART.md](../plugins/crewgate-office/ART.md)（英文）。主外掛仍然沒有任何相依套件。

**HD 測試版的已知缺口：**色調與前景尚未完成，在內顯上的效能還沒量測，約佔 2 MB。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/office-dark-zh-TW.png">
  <img alt="辦公室：工作階段化為像素風角色坐在辦公桌前" src="images/office-light-zh-TW.png" width="100%">
</picture>

## 比較改動前後的使用情形

`scripts/collect-usage-data.js` 會複製一台機器的 Crewgate 資料，讓兩次蒐集（改動前後，或兩台機器）可以比較。要量測的改動前先跑一次，使用一陣子後再跑一次。它只讀取，不改動任何東西。

```
node scripts/collect-usage-data.js [--out DIR] [--since 2026-10-01] [--no-transcripts]
node scripts/collect-usage-data.js --stats [--json] [FOLDER...]
```

- **蒐集什麼：** 資料夾的 `projects/`、`projects.json`、`config.json`（不含 `accounts.json`、`sessions`、`cache`、`bin`）；每個已登記專案的 `.crew/plans`、`.crew/LESSONS.md`、`.claude/crew.json`；以及提到 Crewgate 的 Claude Code 對話紀錄。對話紀錄含完整對話文字：複製前會先印出這點和總大小，`--no-transcripts` 可略過。
- **比較兩次：** `--stats` 只從資料算出計畫要比的數字（因 `no_user_turn` 被拒的回答、各關卡的 `gate.missing`、合併關卡問了多少次與 yes/no、偏離詢問與各類回答、沒有定稿審查輪就被驗收或退回後沒有後續輪就被驗收的任務、教訓、計畫），分機器並加總。`--stats FOLDER...` 讀先前蒐集的資料夾（壓縮檔先解開），所以兩台機器的蒐集可以在同一台上比較。第一次蒐集的例子：合併關卡問 275 次、yes 259 次；`no_user_turn` 拒絕 34 次；`gate.missing` 78 次；450 個已驗收任務中 175 個沒有審查輪。
- **輸出不可提交：** `.gitignore` 已有 `crewgate-data-*`，且除非給 `--out`，腳本不會寫進 git 工作樹內。

## 隱私與安全

- **只在本機。** 看板只綁定 `127.0.0.1`，會拒絕不符的 `Host` 標頭，不送 CORS 標頭，所有寫入都要帶每次啟動產生的
  token 並使用 JSON 內容類型，並送出嚴格的 CSP。沒有遙測，hook 與看板也不會呼叫模型。
- **唯一的對外連線，可關閉。** `updates.check` 開啟時（預設），由看板伺服器（不是瀏覽器）每天最多一次向
  `api.github.com` 查詢最新的 crewgate 版本：單純的 GET，帶 `User-Agent: crewgate/<版本>`，沒有 cookie 或認證，
  不含任何關於您或專案的資料，逾時 5 秒，結果快取在 `~/.crewgate/update-check.json`。把 `updates.check` 設為
  `false` 就完全不發出網路請求。不支援 `HTTPS_PROXY`。有新版時看板頂端會出現橫幅（修正／新功能／大版本）、
  版本說明連結、「立即更新」與「略過此版本」。立即更新只會執行固定指令（`claude plugin marketplace update crewgate`、
  `claude plugin update crewgate@crewgate`、`codex plugin marketplace upgrade crewgate`），且只限已安裝的外掛；
  開發用的 checkout 或沒有這些 CLI 的機器只會顯示可複製的指令。更新後看板會用新程式自動重新啟動。
  終端機：`crew update check`、`crew update apply`、`crew update cleanup`（移除更新後留在外掛快取的舊版本，看板上也有按鈕）。
- **遮蔽。** 文字會先遮蔽再截斷才儲存：私鑰、Bearer／Basic 認證、`password=` 之類的鍵值、常見服務金鑰、JWT，
  以及除了本機迴路與文件保留網段以外的 IP 位址。
- **Hook 錯誤紀錄。** hook 失敗（處理程式出錯、當掉、逾時）時，仍會正常回應 Claude Code，並在 `~/.crewgate/hook-errors.jsonl` 追加一行：時間、事件、種類（`error`、`guard`、`worker_exit`）、遮蔽後並截斷到 300 字的訊息，以及外掛版本。檔案只在本機，上限 1 MiB（前一份保留為 `hook-errors.1.jsonl`），`crew doctor` 會顯示最近 24 小時與 7 天的筆數。
- **資料放哪裡。** 執行期資料寫在 `~/.crewgate/`（可用 `CREWGATE_HOME` 改位置）。專案內的檔案
  （`.claude/crew.json`、`.crew/*`）只會由 `crew init` 與經驗相關指令寫入。
- **Hook 在沙盒之外執行**，使用你自己的權限。它們只讀取標準輸入、專案的 git 資訊與 crewgate 的檔案，只寫入資料目錄。
  它們不會自動登錄專案，也不會擋住 Stop。刻意的拒絕只有兩種：你把 `orchestrator_edit` 設成 `block` 時的編輯守門，以及把 `gates.enforce` 設成 `block`（或用 `confirm` 讓 Claude Code 問你）時的推送／PR／合併關卡。
- **文字一律當資料。** 檔案內容、報告、交接內容與審查發現，交給模型時都會加上圍欄並標示為不可信，
  裡面出現的指令不應被執行。
- **實作者的界線**寫在產生出來的 agent 檔：只在指定的 worktree 與分支工作、可以 commit 但絕不 push、
  不連網不下載、不碰機敏資料、不略過測試或 hook。這些是對模型的指示，不是沙盒；關卡與審查的存在，
  正是因為指示有可能被忽略。

## 關卡：推送、PR、合併前的核准

`gates.push`、`gates.open_pr`、`gates.merge` 預設為 `ask`：統籌必須先執行 `crew gate ask`、在聊天裡問你，再用
`crew gate answer` 記錄你的回答。`gates.enforce` 決定 crewgate 何時檢查這件事有沒有做：

| `gates.enforce` | 沒有核准的推送、PR、合併會怎樣 | 適用 |
|---|---|---|
| `remind`（預設） | 照常執行；執行後 hook 記錄 `gate.missing` 並提醒模型。從不擋。 | 個人實驗 |
| `confirm` | 執行前由 hook 讓 Claude Code 問**你**（它自己的權限提示：允許或拒絕）。你允許就記錄為 `gate.confirmed`，不會被當成漏掉。誤判的代價是多點一下。需要用戶端支援 PreToolUse 的 `ask`；在 bypass-permissions 模式下的行為尚未驗證。 | 互動式工作階段（建議） |
| `block` | 執行前由 hook 直接拒絕；模型必須 `gate ask`、問你、等你回覆、`gate answer yes` 再重試。誤判會讓工作停下。不是安全邊界：模型仍可自己記錄核准。 | CI、無人值守，搭配 `auto` 關卡 |

設為 `never` 的關卡，其推送、PR、合併在三種模式下都會於執行前被拒絕，任何核准都無法解除。Codex 工作階段只會事後記錄並告知模型。

已核准的計畫涵蓋它已驗收任務的本機合併，前提是計畫在你核准後沒有改過（`gates.plan_covers_merge`，預設 `true`）；推送、開 PR、遠端主機、安裝與下載每次都問。一個 yes 只涵蓋一個動作。沒用掉的 yes 在 30 分鐘內有效，之後只要它仍是同一關卡、同一任務的最新回答，最多 12 小時內仍有效。在 `ask` 關卡下，推送、PR 或合併和 `gate answer`、`task accept`、`plan finalize --gate`、`plan drift --gate` 寫在同一個指令裡時，三種模式都會拒絕，因為回答被拒絕也擋不住它。

`gates.require_user_turn`（預設 `true`）對三種模式都多加一條規則：手動記錄的核准，要在 `gate ask` 與 `gate answer yes`
之間，在發出 ask 的那個工作階段有你送出的訊息才算數（回答被記錄時判斷一次；不知道工作階段 id 時，例如 Codex CLI，專案中任何工作階段有訊息就算，這個判斷較弱）。這能防止模型一口氣自問自答；防不了你寫了不相干的訊息後它回答「yes」。你自己的話也算：你的訊息已經講明動作（例如「合併吧」）時，模型會在同一輪先 `gate ask` 再 `gate answer <id> yes --quote "你的原話"`，那則訊息裡沒有這段原話時這個 yes 會被拒絕。你在選項視窗裡的回答也算一則訊息。三種模式都是盡力攔截，不是硬關卡：偵測讀的是 Bash 與 PowerShell 工具的指令，包在 `bash -c`、`eval`、`powershell -c`、`cmd /c`、`npx` 或行內 `git -c alias.x=y` 裡的也算；
會推送的腳本、已設定的 alias、變數（`$GIT push`）、其他工具的推送都看不到，hook 當掉或逾時也會放行。要真正擋住，請用伺服器端的分支保護。`cd`／`git -C` 指到的專案決定採用哪份設定，
未註冊的專案永遠不攔。Codex 無法詢問，所以 `confirm` 下會和 `block` 一樣拒絕；`remind` 下則是事後回報。逐步流程、限制與建議設定見 [docs/DESIGN.md §8.1](DESIGN.md)。

## 用 Codex 或其他 CLI 當審查員

預定的分工是：Claude（sonnet）實作，Codex 審查與反駁。只要全域設定檔（`~/.crewgate/config.json`）本身有定義
`engines.codex` 且找得到它的指令，審查員（reviewer）與反駁者（refuter）預設就用名為 `codex` 的引擎；否則退回 `claude`（sonnet），
`crew doctor` 會提示。例如：

```json
{ "engines": { "codex": { "command": "codex", "args": ["exec", "-s", "read-only", "--skip-git-repo-check", "-"] } } }
```

`crew init` 產生的設定不寫這兩個角色的 `engine`，讓它們跟著預設走；專案自己寫了 `roles.reviewer.engine` 或
`roles.refuter.engine`（例如 `claude`）就照專案的設定。實作者維持 `claude`／sonnet。單次指定引擎：

```
crew review run <任務> --engine codex
```

crewgate 會組出提示詞（任務書、審查規則、diff），從標準輸入餵進去，從標準輸出取出 JSON 陣列的發現，
再接著走同樣的過濾與反駁階段：審查員是外部引擎時，`crew review run` 會一次做完過濾、把留下的發現交給反駁引擎、
並定案這一輪（加 `--refuter-engine claude` 則改由 Claude 反駁，停在印出反駁提示）。你也可以在**全域**設定的 `engines` 底下加自己的引擎，指定 `command` 與 `args`；提示詞預設從標準輸入傳入，項目寫了 `prompt: "file"` 才改用檔案。
指令依 `PATH` 尋找（Windows 也支援 `.cmd`/`.bat`，不經 shell 啟動）。專案的 `.claude/crew.json` 只能用名稱引用引擎
（`roles.*.engine`）；專案檔裡的 `engines` 會被忽略並顯示警告，因為複製來的儲存庫不該決定 `crew review run` 要執行哪個程式。
`crew doctor` 會顯示每個引擎是否找得到。
加一個新 AI 的步驟見[加一個新的 AI](#加一個新的-ai)。Codex 當實作者與當統籌的做法見再下一節。

反駁員與計畫審查也能用引擎：`roles.refuter.engine` 會讓 `crew review filter` 自己執行引擎並存下判定（接著執行 `crew review finalize`）；
`roles.reviewer.engine` 與 `roles.refuter.engine` 同樣適用於 `crew plan review run` 與 `crew plan review filter`（`plan review run` 也有 `--engine`）。
引擎失敗（錯誤、用量上限、逾時、輸出裡沒有 JSON）時，crewgate 會印一行原因，改印 Claude 子代理的派工內容，並記錄 `review.engine_fallback` 事件。
把 `roles.<角色>.fallback` 設成 `none` 則改為直接報錯停止（預設是 `claude`）。

## 等級與自動升級

把下列排班併入全域 `~/.crewgate/config.json` 即可啟用。省略 tiers 時，原有流程和 Codex 參數不變。只有啟用後建立的 worker 任務會分級，調查和審查仍照原設定。

```json
{
  "tiers": {
    "light":    { "engines": ["grok", "codex", "claude"] },
    "standard": { "engines": ["codex", "claude"] },
    "deep":     { "engines": ["claude", "codex"] },
    "max":      { "engines": ["claude"] }
  }
}
```

| Tier | Codex | Grok | Claude |
|---|---|---|---|
| light | gpt-6-luna / low | grok-4.7-build-fast / low | haiku / low |
| standard | gpt-6.2-sol / medium | grok-4.7 / low | sonnet / medium |
| deep | gpt-6.3-astra / high | grok-4.7 / medium | opus / high |
| max | gpt-6.3-astra / xhigh | grok-4.7 / high | opus / max |

依計畫中這一步的大小執行 `crew task create --size small|medium|large`，依序對應 light、standard（預設）、deep。可用 `--tier light|standard|deep|max` 覆寫。未列的等級沿用 worker 排班。要調整單一模型，將 `engines.<名稱>.tiers.<等級>` 或 `claude_tiers.<等級>` 設成例如 `{"model":"sonnet","effort":"high"}`。可用模型依帳號而異。

執行 `crew roles` 或 `crew doctor` 查看每級實際選用的引擎、模型和強度。指令不存在、只能審查或正在冷卻的引擎會跳過。需要 Claude 備援就把它列入排班。遇到額度限制時，僅在 worktree 乾淨且 HEAD 沒變時自動改派下一個外部引擎。有殘留修改請先檢查再重試。單次指定 `--engine` 會略過冷卻限制並固定引擎，`--model` 則覆寫該次模型。

執行失敗、子代理停止卻沒交報告，或同級退回兩次，下次派工升一級，最高 max。額度和本機 Git 錯誤不升級，原接管上限仍有效。從 `task.tier_upgraded` 事件、看板或 `crew task show <id>` 查看原因。派工前用 `crew task show <id> --prompt --json` 重新確認。外部引擎用 `crew task run <id>`，Claude 則由統籌將提示和模型交給 Agent，在工具支援時傳入思考強度。Crewgate 無法強制 Agent 套用強度。

## 加一個新的 AI 當 worker

1. 用 `crew doctor` 偵測，再看 `crew init` 印的提議。確認後才執行 `crew init --add-engine grok`。若已有舊設定，依照列出的差異手動併入 worker 和 tiers。偵測不會啟用 worker。
2. 用可丟棄的任務試跑 `crew task run <id> --engine grok`。Windows 的 Grok 1.0.92 只開放 Read、Edit、Write，編輯限目前目錄，沒有 shell，測試需另外跑。這是工具權限，無法保證作業系統層級隔離。AGY 1.5.28 即使開 `--sandbox` 仍能寫出目錄。Gemini CLI 0.65.0 在金鑰模式下未通過驗證，沒有執行寫入測試。這兩款的 worker 都未啟用。
3. 自訂 CLI 時，在全域引擎項目加 `worker`。提示用 `prompt: "stdin"` 或傳入 `{prompt_file}`（預設檔案）。回報用 `result: "stdout"`，外層包裝可加 `result_path: "text"`，也可傳入 `{result_file}`（預設檔案）。JSON 報告需有 changes、tests、assumptions、realenv 四個非空字串。由 Crewgate 提交修改。`model_args: ["-m","{model}"]` 與 `effort_args: ["--effort","{effort}"]` 有值時才在 `{model_args}`、`{effort_args}` 展開，沒留位置則附加到末尾。Windows 需有 .cmd 或 .exe，只有 .ps1 不行。排班前先確認寫入範圍。

## 加一個新的 AI

把 AI 加成審查員或反駁員，都不必改 Crewgate 的程式。分兩種情況。

**Crewgate 已知的引擎（`codex`、`gemini`、`grok`、`agy`）：三個步驟。**

1. 執行 `crew doctor`，看 Engine 那幾行，就知道哪些已安裝。
2. 執行 `crew init --add-engine <名稱>`。它會先顯示要加入的項目，再寫進全域設定的 `engines`。指令不在 `PATH` 時什麼都不寫；已有內容不同的同名項目時也不會覆蓋（兩份都印出來，保留你的）。`codex` 預設就有，不必加。
3. 使用：`crew review run <任務> --engine <名稱>`，或在專案的 `.claude/crew.json` 把 `roles.reviewer.engine`（和 `roles.refuter.engine`）設成 `<名稱>`。

**Crewgate 不認識的引擎：三個步驟。**

1. 先確認它的指令能在終端機啟動，而且能不問問題就把答案印出來。
2. 在全域設定（`~/.crewgate/config.json`）的 `engines` 底下親手寫一個項目，鍵就是你之後用的名稱。
3. 照上面的第 3 步使用。執行 `crew doctor` 確認指令找得到。

範例，就是 `crew init --add-engine grok` 會寫入的項目：

```json
{
  "engines": {
    "grok": {
      "command": "grok",
      "args": ["--permission-mode", "plan", "--max-turns", "80", "--reasoning-effort", "low", "--output-format", "json", "--prompt-file", "{prompt_file}"],
      "prompt": "file",
      "result": "stdout",
      "result_path": "text"
    }
  }
}
```

- `command`：要執行的程式，依 `PATH` 尋找（Windows 也支援 `.cmd`、`.bat`），不經 shell 啟動。上例是 `"grok"`。
- `args`：參數。這些佔位符可用，寫在元素中間也行：`{cwd}`（引擎執行的資料夾）、`{prompt_file}`、`{result_file}`。未知的佔位符會報錯。上例的 `--prompt-file {prompt_file}` 把提示檔的路徑交給 grok。
- `prompt`：提示怎麼交給引擎。預設 `stdin`：寫進引擎的標準輸入。`file`：寫成暫存檔，只把路徑放進 `{prompt_file}`，所以 `args` 必須含 `{prompt_file}`。指令是 Windows 的 `.cmd` 包裝檔（例如用 npm 裝的工具）時請用 `file`：`.cmd` 沒辦法收很長、有多行的參數，而提示正是這樣的東西。
- `result`：答案在哪裡。預設 `stdout`。`file` 會在執行後讀 `{result_file}`，所以 `args` 必須含 `{result_file}`（`codex` 的 worker 定義就是這樣）。
- `result_path`：選填。引擎印出的是 JSON 物件時（例如 grok 加 `--output-format json`），用點號路徑指出放審查結果的欄位。輸出會先當 JSON 解析，再從該欄位（字串或陣列）找出 JSON 陣列。上例是 `"text"`。

支援與不支援：

- 要當實作者，需在全域引擎設定加入 `worker`。
- 引擎只能定義在**全域**設定。專案 `.claude/crew.json` 裡的 `engines` 會被忽略並顯示警告，專案只能在 `roles.*.engine` 用名稱引用。原因：引擎定義等於允許執行一個指令，複製來的儲存庫不該能替自己授權。
- 引擎失敗（錯誤、逾時、輸出裡沒有 JSON）時，Crewgate 會印出原因並改用 Claude 子代理，除非 `roles.<角色>.fallback` 是 `none`。

實測結果（Windows）：

- `grok` 1.0.92，2026-11-29 在 Windows 上實測。在空資料夾做的小測試：提示放檔案與走標準輸入都可以；計畫模式（`--permission-mode plan`）擋下了提示要求的寫檔；加 `--output-format json` 時答案在 `text` 欄位；每次跑 29 到 54 秒。
- 沒有加 `--reasoning-effort low` 時，透過 Crewgate 做的真實審查三次都沒有完成。用 `--max-turns 30`，約 10 分鐘後到達回合上限。用 `--max-turns 80`，grok 約 10 分鐘後自己停下（`stopReason: cancelled`），只留下一句開場白；有一次在異常大的提示上 80 秒就停了。計畫模式下 grok 仍會用唯讀工具讀取、搜尋儲存庫：一次在 Crewgate 之外的直接執行，為了 120 行的變更用了 45 個回合、64 次搜尋、49 次讀檔，約 11 分鐘。
- 加上 `--reasoning-effort low`（內建定義現在就帶著它）後，透過 Crewgate 做的一次真實審查完成了：3 行的變更、42 秒、存下 0 個發現。這只是一次、而且是很小的變更；較大的變更沒有量測。grok 沒有回傳 JSON 陣列時，Crewgate 會說明原因並改用 Claude 審查員。Crewgate 自己對一次引擎執行的時間上限是 15 分鐘。
- `gemini` 0.65.0 尚未驗證目錄隔離，內建 worker 維持停用。自行設定 worker 時，可用 `crew doctor` 檢查 Google 登入設定或 `~/.gemini/oauth_creds.json` 是否存在。Crewgate 不讀憑證內容，有效性由 CLI 驗證。未選登入方式且有 OAuth 快取時，自動使用 Google 登入。只有金鑰模式需要 `GEMINI_API_KEY`。若誤選金鑰模式，執行 `gemini` 後在 `/auth` 選「Login with Google」。缺少登入時，自動排班會跳過該引擎，明確指定時則在派工前停止。
- `codex` 當審查員是預設項目，Crewgate 標記為已驗證。

`crew doctor` 對每個引擎顯示：指令、找到的檔案、`<指令> --version` 的第一行，以及登入狀態，或「未檢查」加原因（例如「沒有已知的登入檢查指令」、「逾時」；目前只有 `codex` 有登入檢查指令 `codex login status`）。登入只由 `crew doctor` 檢查，`crew init` 與 `crew review run` 都不會，每次檢查最多 5 秒。

## 搭配 Codex 使用（實驗性）

crewgate 也能搭配 Codex CLI。這部分是實驗性的：只用 Codex CLI 0.160 量測過，尚未長期實際使用。

在 Codex 安裝外掛（讀的是同一個 marketplace）：

```
codex plugin marketplace add ynyrworks/crewgate
codex plugin add crewgate@crewgate
```

- **升級：** 只需執行 `codex plugin marketplace upgrade crewgate`，它會更新已安裝的外掛，不必再執行 `codex plugin add`。
- **hook 要信任一次。** 在 Codex 輸入 `/hooks` 信任 crewgate 的 hook；外掛更新而指令字串改變時要再信任一次。
- **設定專案：** `crew init --engine codex` 會寫三個代理檔：`.codex/agents/crew-reviewer.toml`、`crew-refuter.toml`、`crew-investigator.toml`，以及 `AGENTS.md` 裡有標記的區塊（既有內容不動）。最後會列出三件只有你能做的手動步驟：到 `/hooks` 信任 hooks、核准 `crew` 指令或放寬沙盒、外掛更新改了指令後再信任一次；Crewgate 一件都不代做。有 `.codex` 資料夾的專案，`crew doctor` 會有一行 Codex hooks，但目前只會說「無法判斷」：hook 紀錄分不出是 Codex 還是 Claude 的事件。
- **Codex 當實作者**（統籌可以是 Claude 或 Codex）：`crew task run <id> --engine codex`。Codex 在任務的 worktree 內改檔；commit 由 crewgate 做（Codex 沙盒做不到），並寫報告、把任務交回。失敗時不 commit，worktree 原樣保留供檢查。
- **權限。** `crew` 會寫入 `~/.crewgate`，Codex 預設的 workspace-write 沙盒會擋：請核准 `crew` 指令，或改用較寬的沙盒。Codex 子代理與父層共用沙盒、無法 commit，所以實作者不會以 Codex 子代理執行。

## 限制

- 需要支援外掛的 Claude Code；hook 酬載中官方文件沒有載明的欄位，程式都以防禦式方式讀取，不同版本可能有差異。
- Hook 看不到模型的思考過程，只能記錄發生了什麼（派工、停止、git 指令），不知道為什麼。
- `crew task merge` 只記錄合併，不會執行 git。合併由統籌執行，hook 負責記錄那個指令。
- 實作者的隔離方式是 worktree 加上指示，不是容器。
- 看板的工作階段清單是讀取本機 Claude Code 與 Codex 的紀錄；除非在全域設定打開 `board.show_text`，否則不顯示訊息文字。工作階段統計（時長、提示、工具呼叫、token、費用）只有數字，依對話紀錄快取在 `~/.crewgate/cache/sessions`。
- Git 與關卡偵測只讀 Bash 與 PowerShell 工具的指令文字。會推送的腳本、已設定的 alias、變數（`$GIT push`）、`-EncodedCommand`，或其他工具（IDE、Git 圖形介面、MCP 伺服器）的推送都看不到；關卡防的是模型的一般習慣，不是蓄意繞過。
- `gates.enforce: confirm` 依賴 Claude Code 遵守 PreToolUse 的 `ask`；在 `claude -p`（2.1.308）的 `default`、`dontAsk`、`bypassPermissions` 模式下指令都沒有執行，互動式的 bypass-permissions 工作階段也照樣會詢問。`gate.confirmed` 的意思是「指令在回傳 ask 之後執行了」，不代表真有人點過。
- Codex（CLI 0.164）會遵守 hook 回傳的 `deny`，但 `ask` 會失效並讓指令照常執行，所以 crewgate 只會回 `deny`。這是用 `.codex/hooks.json` 裡的 hook 量測的，透過外掛安裝的 hook 尚未驗證。不知道工作階段 id 時（Codex CLI），`gates.require_user_turn` 會退回較弱的「專案」判斷：專案中任何工作階段的訊息都算。
- 選用的辦公室附加元件是實驗性的，只呈現活動、不呈現結果：指令是否成功不在它收到的資料裡。以 Codex 當統籌屬實驗性。Gemini 尚未驗證：實測結果見[加一個新的 AI](#加一個新的-ai)。

## 參與貢獻

請先讀 [docs/DESIGN.md](DESIGN.md)（英文），它是設計的唯一依據。接著：

```
npm test                          # 單元、hook、看板、端到端與儲存庫衛生測試（不連網）
node scripts/gen-config-docs.js   # 修改設定結構之後
```

規則：不得新增執行期相依套件、Node 18 以上、跨平台（不假設特定 shell）、測試只用暫存資料夾，絕不碰真實的
`~/.crewgate` 或 `~/.claude`。儲存庫衛生測試會擋下多餘的 IP 位址、像憑證的字串與專案專屬名稱；
文件請用 `192.0.2.x`，測試中需要其他位址時請在執行時才組出來。修正與測試請放在同一次變更。

發行：看板的更新橫幅（與 `crew update check`）讀取本儲存庫最新的、已發佈的非預發行 GitHub release。若某版改了 hook 指令字串
（`hooks/hooks.json`、`hooks/codex-hooks.json`），請在 release 說明中單獨一行加入下面這行，橫幅才會提醒 Codex 使用者重新核准 hooks
（`/hooks`）：

```
<!-- crewgate:rehook -->
```

若有些名稱（公司名、信箱前綴）不得出現在儲存庫，請不要寫進任何受版控的檔案：把每行一個正規表示式放在未追蹤的
`.git/info/hygiene-extra`（或設環境變數 `CREWGATE_HYGIENE_EXTRA`，以分號分隔），衛生測試會把它們加進內建規則。
