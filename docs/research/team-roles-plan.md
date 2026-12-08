# 分工強化計劃：最近的難題，以及「三個 AI 開公司」分工法對照

日期：2026-12-07。分支：`feat/team-roles-hardening`（從 `rc/0.21` 的 `02740d6`，0.28.0 發布紀錄）。只 commit，沒有 push 或合併。

參考來源：一段影片的逐字稿（作者讓 Claude 當唯一大腦、Gemini 當軍師、GPT 當執行者，五天約 200 輪磨出一套分工規則）。

## 結論

- 這次做了四件事：用 hook 鎖住派工與驗收權限（I1）、外部引擎審查提示加「資料都在訊息裡」（I3）、已驗收的調查任務不再算未結案（I4）、彙報規則加「人話過濾」（I5）。都有測試，也做了控制組：拿掉產品碼改動後，新測試 6 個失敗；放回去後通過。
- 影片八點裡，Crewgate 已經做到「唯一大腦」和「跨模型驗收」的骨架，「排班表」只做了一半（`roles` 表在，但引擎在全域設定、模型寫在 agent 檔）。「依額度調度」和「記偏好」完全沒有，需要先由主人決定門檻和自動化程度，所以這次只寫進計劃。
- 最近最常出現、還沒處理的問題是「worker 留下行程」的警告：111 個任務有 67 個被警告，136 次檢查有 115 次報警，其中 75 次是「同時有別的 worker 在跑」造成的。警告多到沒人看，就跟沒有一樣。這是下一步最值得做的事（D1）。

## 第一部分：難題清單

來源：近 30 天 git log（2026-11-07 起，約 120 個非合併 commit）、CHANGELOG 0.26.0 到 0.28.0、`docs/research/` 的四份報告、D 槽 crewgate 專案事件紀錄（`~/.crewgate/projects/pd056722b72/events.jsonl`）、crew 任務與經驗紀錄、`D:/crewgate-pressure-logs`。GitHub 沒有 issue，只有一個開著的 PR #1。共用知識庫 `狀況與解法\` 裡沒有 Crewgate 的條目。

| # | 現象 | 頻率／證據 | 狀態 | 建議修法 | 優先 |
|---|---|---|---|---|---|
| P1 | 任務驗收時常看到「worker 停止後還有 N 個程序」 | 事件 `task.leftovers` 136 次，115 次 count>0，75 次標 `shared`（別的 worker 同時在跑）；111 個任務有 67 個被警告。任務報告裡的例子是 grep、tr、sleep、node | **第二輪已修（D1，cad4cbb）** | 用 job 或父行程鏈判斷歸屬，只報這個 worker 自己的子行程；看不出歸屬的另列一行，不算警告（D1） | 高 |
| P2 | Windows CI 偶發失敗，重跑就過 | board-autostart、hooks-contract 延遲、holder 30 秒逾時、fixture 的 `git add` 無訊息 exit 1；`docs/research/ci-flaky-tests-report.md`；調查任務 `t-20261127-59z3` | 有 workaround（放寬時限、失敗時印證據、重跑一次）；原因未證實，未改的程式碼 40 個 job 也沒重現 | 等 Repeat workflow 累積到真的失敗，再看印出的證據；不要再盲改時限 | 中 |
| P3 | grok 當審查者跑不完或回錯格式 | `review.engine_fallback` 6 次（2026-11-29）：grok `max turns reached` 1 次、`no JSON array in field "text"` 2 次；調查 `t-20261129-wq48`：120 行 diff 用掉 45 回合、116 次工具呼叫、約 11 分鐘、2.72 美元 | 0.28 改成 `--reasoning-effort low` 與 80 回合，能跑完但仍會逐檔查 | 提示第一行說「資料都在訊息裡，不要讀檔或執行指令」：調查實測 1 回合、0 次工具、0.10 到 0.21 美元。**本次已做（I3）** | 高 |
| P4 | gemini 無法當審查者 | 3 次失敗：缺 `GEMINI_API_KEY`（exit 41）、cmd.exe EOF、只回一個 `}` | 未修；0.28 已寫明未驗證 | 主人決定要不要設 API 金鑰或登入；之前範本維持「最佳猜測」 | 低 |
| P5 | 調查任務驗收後永遠顯示為「未結案」 | session 開頭的狀態列 `accepted=4`，四個都是調查任務；調查沒有分支，不會變成 `merged` | **本次已修（I4）** | — | 中 |
| P6 | 子代理存檔被拒，統籌代送 | 調查 `t-20261127-fjzg`：「調查者的寫入工具拒絕寫報告檔，由統籌代為送出」；0.26 為審查者加了三種存檔方式與「最後訊息就是 JSON」的退路 | 審查者有 workaround；調查者和 worker 沒有 | `task report` 加 `--report-stdin`，或允許報告就是最後訊息，統籌用 `task report --from-message` 存（D4） | 中 |
| P7 | 執行者可以跑統籌專用的 crew 指令 | 程式碼：`agentlimits.js` 只擋 git、以名稱殺行程、無限迴圈；worker 跑 `crew task accept`、`crew gate answer` 不會被擋。目前沒有實際發生的紀錄 | **本次已修（I1）** | — | 高（影片的真實事故） |
| P8 | worker 從標準輸入餵腳本給直譯器，卡住留下行程 | 壓力測試 W1、W3 各一次，各留 5 個行程；0.27 加了規則，報告說「沒能證明規則改變行為」。本次工作中我自己也犯了一次（`python - <<EOF` 卡住，已用 TaskStop 停掉，查過沒有殘留） | 只有文字規則 | 加進 `agentlimits.js`：`python -`、`node -` 搭配 heredoc 且沒有 `timeout` 時擋下（D5） | 中 |
| P9 | `git stash` 被不同 worktree 的 worker 互相 pop | 經驗 `worker-no-git-stash`（2026-11-19）；壓力測試沒有規則的組 6/6 用 stash | 文字規則有效（有規則 12 次 0 次用） | 經驗紀錄標成「機械性」，可以加進 hook：worker 的 `git stash push/pop/apply/drop` 擋下（D5） | 低 |
| P10 | 真機檢查做不完 | 0.26：測試機的 Claude Code CLI 沒登入，審查者、反駁者、調查者都沒實跑；0.25 的問答元件回覆也沒看過 | 未做 | 主人登入後一次補跑；列在 ROADMAP「0.26 real-run checks」 | 中 |
| P11 | 發布流程出錯 | 經驗：tag 早於 CI 綠燈（已升為規則）、release record 早於合併紀錄、修正後沒再審就發布、合併後超過大小限制 | 有規則與 `crew release check` | 把 `record-after-main`、`re-review-after-fix` 兩條升為規則（要主人同意） | 低 |
| P12 | 改技能檔沒跑到所有讀那個檔的測試 | 經驗 `skill-edit-runs-content-test`、`skill-line-limit-two-tests`，兩次退回 | 有經驗未升格 | 任務書範本加一行：改 SKILL.md 要列出 `grep -l SKILL.md test/` 找到的所有測試 | 低 |
| P13 | PR #1（審查者預設改 Codex）卡在 reviewing 一個月 | 任務 `t-20261107-3ddk`：第 2 輪 4 個 minor 發現都成立，沒有退回也沒有結案 | **主人已核准，第二輪已在本機合進 rc/0.21（c6aa3d4）；GitHub 上的 PR 要等 push 後才會關** | — | 中 |
| P14 | 兩個「工作階段在回合中結束」的待辦 | `needs.json` #1、#2，2026-11-29 | 等主人確認 | 看過就 `crew need done` | 低 |
| P15 | board 偶爾被直接殺掉 | ROADMAP Known issues；原因未查明 | 有 autostart 當 workaround | 維持現狀，等下一次有 `alive` 時間可以對 | 低 |

## 第二部分：影片分工法對照

| # | 影片的做法 | Crewgate 現況 | 判定 | 本次處理 |
|---|---|---|---|---|
| 1 | 唯一大腦：只有一個協調者拆任務、驗收 | 技能寫明統籌不實作；hook 擋統籌改程式碼（`limits.orchestrator_edit`）；子代理的工具清單沒有 Agent 工具。但子代理可以透過 Bash 跑 `crew task create/accept`、`crew gate answer` | 部分有 | **I1**：用 hook 擋 |
| 2 | 獨立的模型排班表，換代只改一張表 | `.claude/crew.json` 的 `roles`（每個角色的 engine、model、agent、fallback）就是這張表；引擎的指令定義在全域 `engines`。缺點：表分在兩個檔，沒有一個指令能一眼看到「誰做什麼」 | 部分有 | **第二輪已做**：單一排班表（全域 `roles`）＋ `crew roles` |
| 3 | 依額度調度：低於門檻改派；協調者冷卻時代理接手 | 只有失敗後退回：審查者或反駁者的外部引擎出錯、逾時、沒有 JSON 時改用 Claude（`roles.*.fallback`）。不知道剩餘額度；沒有代理協調者 | 部分有（只有失敗後） | **第二輪已做（D3）**：額度錯誤→冷卻到重置時間、改派排班表下一家。代理協調者不做（理由見下） |
| 4 | 記偏好：同類任務手動換兩次模型就寫進長期偏好 | 沒有。經驗（lessons）機制是「同一個 key 出現 3 天就建議升格」，形式接近 | 沒有 | **第二輪已做（D6）**：只提議，主人原話確認才寫 |
| 5 | 權限用程式鎖：執行者沒有派工入口；協調者不能私自停用隊友 | 有一部分：審查者不能改工作樹、不能以名稱殺行程（hook）；閘門回答要使用者的回合（`gates.require_user_turn`）。執行者能跑派工指令；統籌可以直接改 `.claude/crew.json` 的 `roles`（在 `orchestrator_edit_allow` 內），改了沒有紀錄 | 部分有 | **I1** 做了前半；後半是計劃 D7 |
| 6 | 中大型任務先寫分派判斷，不派要寫理由 | 統籌不實作是硬規定，例外只有「退回兩次後接手」，而且會記成 takeover 經驗；小修改也必須是 crew 任務；`--outside-plan` 要寫理由 | 已有（更嚴） | 不做 |
| 7 | 跨廠驗收：做事的不能自己打分，交給另一家 | 審查者、反駁者都是獨立子代理，看不到 worker 的報告；`roles.reviewer.engine` 可以設成 codex 或 grok。但預設全是 Claude，等於同一家審同一家 | 部分有 | 不改預設（PR #1 待決定）；計劃 D8：`crew doctor` 標出「worker 和審查者是同一個引擎」 |
| 8 | 人話過濾：彙報只講做了什麼、還差什麼、要主人決定什麼 | 技能要求每則訊息結尾一行狀態列（「等你決定」或「不用你做事」）；worker 報告有字數上限與固定段落 | 部分有 | **I5**：技能加一條：彙報講做了什麼、還差什麼、要決定什麼，不轉述 worker 的鋪陳與免責；沒跑或沒驗證的事講一次 |

## 本次實作

| 項目 | 對應 | 改了什麼 | 測試 |
|---|---|---|---|
| I1 | 影片 1、5；P7 | `lib/hooks/agentlimits.js` 新增 `orchestratorCrew()`：worker、審查者、反駁者、調查者跑 `crew`、`crew.cmd` 或 `node …/crew.js` 的統籌專用指令時，PreToolUse 拒絕並記 `agent.limit`（`command` 只記 `crew <group> <action>`，不記參數）。`prefilter.js` 讓子代理的 `crew` 不走快速放行；中英文拒絕訊息 | `test/hooks-agent-crew.test.js`（7 個）：四種角色 × 31 個指令 × 5 種 CLI 寫法；允許清單；包在 bash -c、PowerShell、`&&`、`timeout` 裡也擋；主 session 不擋；文字裡出現 crew 指令不擋；事件不含參數 |
| I3 | P3 | `lib/commands/review.js`：外部引擎的任務審查與反駁提示第一行加 `INLINE_ONLY`。計劃審查提示不動（計劃審查本來就要讀 repo 檔案查證） | `test/review-engine-inline.test.js`：假引擎存下收到的提示，檢查兩個角色的第一行，並確認 diff 仍在提示裡 |
| I4 | P5 | `lib/hooks/session-start.js`：`accepted` 且 `role: investigate` 不算未結案 | `test/hooks-session-leftovers.test.js` 新增 1 個：已驗收的調查不列、已驗收的 worker 任務照列 |
| I5 | 影片 8 | `skills/crew/SKILL.md`「How a turn ends」加一條 | `test/workflow-content.test.js` 新增 1 個；技能行數仍在 250 行內 |

文件：`docs/DESIGN.md` 8.2 節、`CHANGELOG.md` 的 Unreleased。

## 留在計劃裡的項目

| 項目 | 內容 | 為什麼這次不做 |
|---|---|---|
| D1 ✅ 第二輪完成 | 留下行程的歸屬：只報 worker 自己的子行程（Windows 用 session 的 Job Object 或父行程鏈，POSIX 用行程群組），歸屬不明的另列，不算警告 | 要改 `subagent-stop` 與 `leftovers.js` 的偵測方式，還要在真機上量，不是一次能驗完的範圍 |
| D2 ✅ 第二輪完成（版本、登入狀態沒做） | `crew roles`：一張表列出每個角色的引擎、模型、agent、退回方式，以及引擎指令在不在、版本、登入狀態（沿用 `crew doctor` 的偵測） | 要先等主人確認排班表要不要放在一處（見決定 1） |
| D3 ✅ 第二輪完成 | 額度調度：外部引擎失敗原因是額度或速率限制（`usage limit`、`rate limit`、`quota`、HTTP 429）時，把該引擎標成「冷卻」N 分鐘，期間同角色直接用 fallback，不必每次等它失敗；狀態寫在 `~/.crewgate`，`crew doctor` 顯示。剩餘百分比各家 CLI 沒有穩定可讀的介面，所以只能從失敗訊息判斷，做不到影片的「低於 30% 就改派」 | 門檻與冷卻時間要主人決定；也需要實際的額度錯誤訊息樣本（目前只有測試裡假的 `usage limit`） |
| D4 | 調查者和 worker 存報告被拒時的退路：最後訊息就是報告，統籌用一個指令存 | 要動 task 指令與兩個 agent 檔，順便要做壓力測試 |
| D5 | 把兩條機械性的經驗改成 hook：從標準輸入餵腳本給直譯器（沒有 `timeout`）、worker 的 `git stash` | 小，但和 I1 改同一個檔，分開一個任務審查比較清楚 |
| D6 ✅ 第二輪完成（門檻改為連續 3 次，只提議） | 記偏好：同一個角色連續兩次用 `--engine` 換掉排班表上的引擎，`crew review run` 印一行建議 `roles.<角色>.engine=<引擎>`，並記成一則經驗；不自動改設定 | 自動改排班表會跟 D7 衝突（等於讓模型改自己的排班），要主人決定要不要自動 |
| D7 | 排班表變更要看得到：`roles.*` 的 engine、model、fallback 變了，就記 `config.changed`（同 `plan-settings.js` 對 `plan.*` 的做法），下一次 session 開頭和 board 的專案頁顯示「排班表被改了：reviewer codex → claude」 | 要擴充 `plan-settings.js` 與 board API，另開任務 |
| D8 | `crew doctor` 標出 worker 和審查者是同一個引擎（「自己審自己」），只提醒 | 預設就是全 Claude，提醒會一直出現；要先決定 PR #1 |

## 不做的項目

- **代理協調者**（影片：Claude 冷卻時 Gemini 戴上代理總經理頭銜）。Crewgate 的統籌就是使用者開的那個 session，Crewgate 不啟動它，也接不了手。而且「唯一大腦」本身就是影片的第一條：讓另一家模型臨時當統籌，正是影片第二天翻車的多頭指揮。統籌額度用完時，現有的 `crew handoff create` 交接加上下一個 session 讀取，就是比較安全的接手方式。
- **分派判斷**（影片第 6 點）。Crewgate 的統籌不准實作，比「先寫分派判斷」更嚴，再加一條只會讓技能變長。
- **改審查預設為另一家**（影片第 7 點）。PR #1 就是這件事，已經審過兩輪，等主人決定，不在這裡重做。
- **在這台機器實跑 grok 或 codex 驗證 I3**。每次都要花錢也要登入，這次沒跑；量測沿用調查 `t-20261129-wq48`（同一行文字、手動加入）。

## 測試結果

- 新測試與相關檔案：`hooks-agent-crew`、`hooks-agent-limits`、`review-engine-inline`、`hooks-session-leftovers`、`workflow-content`、`lessons-used`、`plan-drift-board`、`board-activity` 全部通過。
- 控制組：用 `git diff -- lib` 存下產品碼改動、`git checkout -- lib` 還原，跑三個新測試檔，6 個新測試失敗、舊測試 11 個通過；再 `git apply` 放回。
- 完整測試（`npm test`，Node 24.9，Windows，透過 crew slot）：1365 個測試，1360 通過、0 失敗、5 略過，約 6 分 11 秒。
- 三個新測試檔再連跑 3 次：每次 17 個全部通過。

## 建議主人決定的事

1. 排班表要不要合在一處：維持「角色在專案 `crew.json`、引擎在全域設定」並加 `crew roles` 唯讀檢視（建議），還是把每個角色預設用哪個引擎也移到全域，讓換代只改一個檔。
2. 額度調度（D3）：要不要做；遇到額度或速率限制錯誤後，該引擎冷卻多久（建議 30 分鐘），冷卻期間是改用 Claude 還是直接停下來問你。影片的「剩 30% 就改派」做不到，因為各家 CLI 沒有可靠的剩餘額度可讀。
3. PR #1（審查者與反駁者預設改 Codex）：合併、改成「init 時詢問」，或關掉。這決定了預設是不是「跨廠驗收」。
4. 記偏好（D6）：只提議（建議），還是連續兩次就自動寫進排班表。
5. gemini：要不要設 API 金鑰或登入讓它能當審查者；不設的話，範本保持「未驗證」。
6. 兩條經驗要不要升為規則：`record-after-main`、`re-review-after-fix`（發布流程）。

## 第二輪（2026-12-08）

主人對第一輪的決定：合併第一輪、PR #1 核准合併、D1 修警告、排班表合成一張、額度冷卻改派、記偏好只提議。Gemini 金鑰先不設，排班表裡 Gemini 保持未啟用。

| 項目 | commit | 做了什麼 | 測試（新測試都做了控制組：拿掉產品碼改動會失敗） |
|---|---|---|---|
| 合併第一輪 | ac1ba16 | `feat/team-roles-hardening` 以 `--no-ff` 在本機合進 `rc/0.21` | 完整測試通過 |
| PR #1 | cbea4cc、c6aa3d4 | 與 `rc/0.21` 有 15 個衝突，在 `merge/pr1-codex-review` 解完後合進 `rc/0.21`；沒有 push，所以 GitHub 上的 PR 還開著 | 1376 個，1371 過、0 失敗、5 略過 |
| D1 殘留行程警告 | cad4cbb、ca0364b | 每個 worker 執行 shell 指令的起訖時間按 agent 記下，殘留行程用建立時間對回是誰的指令造成；別的 worker 或統籌造成的不再警告，兩邊同時在跑的列為「不明」 | `hooks-leftovers-owner`（9 個），控制組 7 個失敗 |
| 單一排班表 | 2492a25 | 全域設定的 `roles` 是唯一的表（引擎或依序的 `engines`、模型、agent、退回方式）；專案的 `roles` 只覆寫個別欄位；讀取點都改讀 `roster.engineOf`；新增唯讀 `crew roles` | `roster`（7 個），控制組 4 個失敗 |
| 額度冷卻改派 | d933cc3 | 引擎失敗且訊息是用量／額度／速率限制時，冷卻到訊息裡寫的重置時間（讀不到就 30 分鐘），同一個指令內改問排班表下一家；冷卻中略過，時間過了自動恢復；全部冷卻才退回 Claude | `engine-cooldown`（7 個，連跑 3 次都過），控制組 2 個失敗 |
| 記偏好只提議 | dc5af66 | 同一角色連續 3 次用 `--engine` 換成同一家，就印一則白話提議（執行輸出、`crew roles`、session 開頭）；只有 `crew roles accept ... --quote "<主人原話>"` 而且原話在主人這一回合的訊息裡，才寫進排班表 | `role-prefs`（5 個，連跑 3 次都過），控制組 4 個失敗 |

都在 `feat/team-roles-round2`（從合併後的 `rc/0.21` 開），沒有 push，也沒有合併。

還沒做：D4、D5、D7、D8；`crew roles` 不顯示引擎版本與登入狀態；冷卻只看失敗訊息，讀不到剩餘額度；記偏好只看 `--engine` 類參數，主人直接改設定檔不算。

第二輪完整測試（`npm test`，Node 24.9，Windows）：1404 個測試，1399 通過、0 失敗、5 略過，約 6 分 5 秒。第一次跑有 1 個失敗：快速路徑測試沒把 D1 新增的 `shellwin.js`（只用內建模組）列進允許清單，已在 ca0364b 修正。
