let currentSourceCode = "";
let currentFileName = "sequence";
let inspectInfo = null;

let stdinHistory = [];      // scanfの瞬間に入力された値の履歴
let cliArgsHistory = [];    // 実行の瞬間に入力された実行時引数
let analysisData = null;    // analyzer.py から返された最新JSON

let allVariables = [];
let selectedVariables = new Set();
let executionSteps = [];
let currentStepIndex = 0;
let currentZoom = 1.0;

// 表示モード: "code-seq" | "code-macro" | "macro-seq"
let viewMode = "code-seq";
let macroTransitionMode = "code-macro";
let autoMacroTransition = true;

// DOM要素
const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const selectFileBtn = document.getElementById("select-file-btn");
const fileNameDisplay = document.getElementById("file-name-display");
const runBtn = document.getElementById("run-btn");

const entryArgsBadge = document.getElementById("entry-args-badge");
const scanfBadge = document.getElementById("scanf-badge");
const macroBadge = document.getElementById("macro-badge");
const featureHint = document.getElementById("feature-hint");

const errorPanel = document.getElementById("error-panel");
const errorMessage = document.getElementById("error-message");

const viewToolbar = document.getElementById("view-toolbar");
const viewTabs = Array.from(document.querySelectorAll(".view-tab"));
const autoMacroCheckbox = document.getElementById("auto-macro-checkbox");
const macroTargetSelect = document.getElementById("macro-target-select");

const workspace = document.getElementById("workspace");
const leftPane = document.getElementById("left-pane");
const leftPaneTitle = document.getElementById("left-pane-title");
const codeLineCount = document.getElementById("code-line-count");
const codeViewerWrapper = document.getElementById("code-viewer-wrapper");
const leftMacroWrapper = document.getElementById("left-macro-wrapper");
const paneResizer = document.getElementById("pane-resizer");

const rightPaneTitle = document.getElementById("right-pane-title");
const diagramControls = document.getElementById("diagram-controls");
const varSelectorBar = document.getElementById("var-selector-bar");
const stepControlBar = document.getElementById("step-control-bar");
const prevStepBtn = document.getElementById("prev-step-btn");
const nextStepBtn = document.getElementById("next-step-btn");
const skipToEndBtn = document.getElementById("skip-to-end-btn");
const stepIndicator = document.getElementById("step-indicator");
const stepPhaseBadge = document.getElementById("step-phase-badge");

const scanfPromptBar = document.getElementById("scanf-prompt-bar");
const scanfPromptDesc = document.getElementById("scanf-prompt-desc");
const scanfPromptForm = document.getElementById("scanf-prompt-form");
const scanfValueInput = document.getElementById("scanf-value-input");
const scanfPromptError = document.getElementById("scanf-prompt-error");

const scanfEditBar = document.getElementById("scanf-edit-bar");
const scanfEditText = document.getElementById("scanf-edit-text");
const scanfReinputBtn = document.getElementById("scanf-reinput-btn");

const diagramViewport = document.getElementById("diagram-viewport");
const diagramCanvas = document.getElementById("diagram-canvas");
const rightMacroWrapper = document.getElementById("right-macro-wrapper");

const zoomInBtn = document.getElementById("zoom-in-btn");
const zoomOutBtn = document.getElementById("zoom-out-btn");
const zoomResetBtn = document.getElementById("zoom-reset-btn");
const zoomLevelText = document.getElementById("zoom-level");
const exportSvgBtn = document.getElementById("export-svg-btn");

// 実行時引数モーダル
const entryArgsModal = document.getElementById("entry-args-modal");
const entryArgsTitle = document.getElementById("entry-args-title");
const entryArgsDesc = document.getElementById("entry-args-desc");
const entryArgsFields = document.getElementById("entry-args-fields");
const entryArgsPreview = document.getElementById("entry-args-preview");
const entryArgsError = document.getElementById("entry-args-error");
const entryArgsForm = document.getElementById("entry-args-form");
const entryArgsCloseBtn = document.getElementById("entry-args-close-btn");
const entryArgsCancelBtn = document.getElementById("entry-args-cancel-btn");

function updateRunButtonState() {
  runBtn.disabled = !(isEngineReady && currentSourceCode.trim().length > 0);
}

// ファイル選択・ドラッグ＆ドロップ
selectFileBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  fileInput.click();
});

dropZone.addEventListener("click", () => fileInput.click());

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("dragover");
});

dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));

dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");
  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    handleFile(e.dataTransfer.files[0]);
  }
});

fileInput.addEventListener("change", (e) => {
  if (e.target.files && e.target.files.length > 0) {
    handleFile(e.target.files[0]);
  }
});

async function handleFile(file) {
  const reader = new FileReader();
  reader.onload = async (event) => {
    currentSourceCode = event.target.result;
    currentFileName = file.name.replace(/\.[^/.]+$/, "");
    fileNameDisplay.textContent = file.name;
    hideError();
    resetExecutionState();
    renderSourceCode(currentSourceCode, {});
    updateFeatureBadgesQuick(currentSourceCode);
    updateRunButtonState();

    if (isEngineReady) {
      await refreshInspectInfo();
    }
  };
  reader.onerror = () => showError("ファイルの読み込みに失敗しました。");
  reader.readAsText(file, "UTF-8");
}

function updateFeatureBadgesQuick(code) {
  const hasScanf = /\bscanf\s*\(/.test(code);
  const macroMatches = code.match(/^[ \t]*#[ \t]*define\s+\w+/gm) || [];
  const hasCliArgs = /\bmain\s*\(\s*int\s+\w+\s*,/.test(code);

  scanfBadge.classList.toggle("hidden", !hasScanf);
  entryArgsBadge.classList.toggle("hidden", !hasCliArgs);
  if (macroMatches.length > 0) {
    macroBadge.textContent = `#define マクロ ${macroMatches.length}件検出`;
    macroBadge.classList.remove("hidden");
  } else {
    macroBadge.classList.add("hidden");
  }

  const anyBadge = hasScanf || hasCliArgs || macroMatches.length > 0;
  featureHint.classList.toggle("hidden", anyBadge);
  if (!anyBadge) {
    featureHint.textContent = "準備完了：「実行（ステップ開始）」を押してください";
  }
}

async function refreshInspectInfo() {
  if (!isEngineReady || !currentSourceCode.trim()) return null;
  try {
    const info = await inspectCCode(currentSourceCode);
    if (info.status === "ok") {
      inspectInfo = info;
      const hasEntryArgs = info.entry_args && info.entry_args.mode !== "none";
      entryArgsBadge.classList.toggle("hidden", !hasEntryArgs);
      if (hasEntryArgs) {
        entryArgsBadge.textContent =
          info.entry_args.mode === "cli"
            ? "実行時引数 (argc, argv) 検出"
            : `関数引数 (${info.entry_args.params.map((p) => p.name).join(", ")}) 検出`;
      }
      const mCount = (info.macros || []).length;
      macroBadge.classList.toggle("hidden", mCount === 0);
      if (mCount > 0) {
        macroBadge.textContent = `#define マクロ ${mCount}件検出`;
      }
      renderSourceCode(currentSourceCode, info.macro_usages || {});
      const anyVisible =
        !entryArgsBadge.classList.contains("hidden") ||
        !scanfBadge.classList.contains("hidden") ||
        !macroBadge.classList.contains("hidden");
      featureHint.classList.toggle("hidden", anyVisible);
    }
    return info;
  } catch (_) {
    return null;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderSourceCode(code, macroUsagesByLine = {}) {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  codeLineCount.textContent = `${lines.length} 行`;

  const table = document.createElement("table");
  table.className = "code-table";

  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    const tr = document.createElement("tr");
    tr.dataset.line = String(lineNum);

    if (macroUsagesByLine && macroUsagesByLine[String(lineNum)]) {
      tr.classList.add("has-macro-usage");
      tr.title = "クリックしてこの行のマクロ展開図を表示";
      tr.addEventListener("click", () => {
        if (!analysisData) return;
        const idxStep = executionSteps.findIndex(
          (st) => st.line === lineNum && st.phase === "macro"
        );
        if (idxStep >= 0) {
          currentStepIndex = idxStep;
        }
        viewMode = macroTransitionMode;
        syncViewAndRender();
      });
    }

    const tdNum = document.createElement("td");
    tdNum.className = "line-num";
    tdNum.textContent = lineNum;

    const tdCode = document.createElement("td");
    tdCode.className = "line-code";
    if (typeof hljs !== "undefined") {
      tdCode.innerHTML = hljs.highlight(line || " ", { language: "c" }).value;
    } else {
      tdCode.innerHTML = escapeHtml(line || " ");
    }

    tr.appendChild(tdNum);
    tr.appendChild(tdCode);
    table.appendChild(tr);
  });

  codeViewerWrapper.innerHTML = "";
  codeViewerWrapper.appendChild(table);
}

// 実行ボタン：実行時引数が必要なら実行の瞬間にモーダルを表示
runBtn.addEventListener("click", async () => {
  if (!isEngineReady || !currentSourceCode) return;
  hideError();

  const info = await refreshInspectInfo();
  if (info && info.status === "error") {
    showError(info.message);
    resetExecutionState();
    return;
  }

  const entryArgs = info && info.entry_args ? info.entry_args : { mode: "none" };
  if (entryArgs.mode === "cli" || entryArgs.mode === "params") {
    openEntryArgsModal(entryArgs);
    return;
  }

  stdinHistory = [];
  cliArgsHistory = [];
  await startOrResumeExecution(0, false);
});

// 実行時引数モーダル制御
function openEntryArgsModal(entryArgs) {
  entryArgsFields.innerHTML = "";
  entryArgsError.classList.add("hidden");
  entryArgsError.textContent = "";

  if (entryArgs.mode === "cli") {
    entryArgsTitle.textContent = "実行時引数（コマンドライン引数）の入力";
    entryArgsDesc.textContent =
      `main(${entryArgs.argc_name}, ${entryArgs.argv_name}) が検出されました。プログラム実行時に渡す引数をスペース区切りで入力してください（空欄のまま実行も可能）。`;

    const row = document.createElement("div");
    row.className = "modal-field-row";
    const lbl = document.createElement("label");
    lbl.htmlFor = "cli-args-input";
    lbl.textContent = "./program に渡す引数:";
    const inp = document.createElement("input");
    inp.id = "cli-args-input";
    inp.type = "text";
    inp.placeholder = "例: 10 25";
    inp.value = cliArgsHistory.join(" ");

    const updatePreview = () => {
      const tokens = inp.value.trim() ? inp.value.trim().split(/\s+/) : [];
      const argv = ["./program", ...tokens];
      entryArgsPreview.textContent =
        `${entryArgs.argc_name} = ${argv.length}\n` +
        argv.map((v, i) => `${entryArgs.argv_name}[${i}] = "${v}"`).join("\n");
      entryArgsPreview.classList.remove("hidden");
    };
    inp.addEventListener("input", updatePreview);
    row.appendChild(lbl);
    row.appendChild(inp);
    entryArgsFields.appendChild(row);
    updatePreview();

    entryArgsModal.classList.remove("hidden");
    setTimeout(() => inp.focus(), 20);
  } else {
    entryArgsTitle.textContent = `関数 ${entryArgs.func_name}() の実行引数入力`;
    entryArgsDesc.textContent =
      "実行開始時に関数へ渡す各引数の値を入力してください。";
    entryArgsPreview.classList.add("hidden");

    (entryArgs.params || []).forEach((p, idx) => {
      const row = document.createElement("div");
      row.className = "modal-field-row";
      const lbl = document.createElement("label");
      lbl.htmlFor = `entry-param-${idx}`;
      lbl.textContent = `${p.name} (${p.type}):`;
      const inp = document.createElement("input");
      inp.id = `entry-param-${idx}`;
      inp.dataset.paramIdx = String(idx);
      inp.type = "text";
      inp.placeholder = "数値を入力 (例: 5)";
      inp.value = cliArgsHistory[idx] !== undefined ? cliArgsHistory[idx] : "0";
      row.appendChild(lbl);
      row.appendChild(inp);
      entryArgsFields.appendChild(row);
    });

    entryArgsModal.classList.remove("hidden");
    const firstInput = entryArgsFields.querySelector("input");
    if (firstInput) setTimeout(() => firstInput.focus(), 20);
  }
}

function closeEntryArgsModal() {
  entryArgsModal.classList.add("hidden");
}

entryArgsCloseBtn.addEventListener("click", closeEntryArgsModal);
entryArgsCancelBtn.addEventListener("click", closeEntryArgsModal);

entryArgsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const entryArgs = inspectInfo && inspectInfo.entry_args ? inspectInfo.entry_args : { mode: "none" };
  let args = [];
  if (entryArgs.mode === "cli") {
    const inp = document.getElementById("cli-args-input");
    const raw = inp ? inp.value.trim() : "";
    args = raw ? raw.split(/\s+/) : [];
  } else {
    const inputs = Array.from(entryArgsFields.querySelectorAll("input"));
    for (const inp of inputs) {
      const v = inp.value.trim();
      if (!v) {
        entryArgsError.textContent = "すべての引数に値を入力してください。";
        entryArgsError.classList.remove("hidden");
        return;
      }
      args.push(v);
    }
  }

  cliArgsHistory = args;
  stdinHistory = [];
  closeEntryArgsModal();
  await startOrResumeExecution(0, false);
});

/**
 * 解析実行（または scanf 入力後の継続実行）
 */
async function startOrResumeExecution(targetStepIdx, isResumeAfterScanf) {
  hideError();
  runBtn.disabled = true;
  runBtn.textContent = "解析中...";

  try {
    const result = await runCAnalysis(currentSourceCode, stdinHistory, cliArgsHistory, true);

    if (result.status === "error") {
      if (isResumeAfterScanf) {
        // scanfの不正入力エラー時は直前の入力値だけ取り消し、現在ステップに留まって再入力させる
        stdinHistory.pop();
        scanfPromptError.textContent = result.message;
        scanfPromptError.classList.remove("hidden");
        scanfValueInput.focus();
        scanfValueInput.select();
        return;
      }
      showError(result.message);
      resetExecutionState();
      return;
    }

    const prevVarsSet = new Set(allVariables);
    const vars = result.variables || [];
    const steps = result.steps || [];

    if (vars.length === 0 || steps.length === 0) {
      showError("シーケンス図の対象となる変数（int, float, double）の操作が見つかりませんでした。");
      resetExecutionState();
      return;
    }

    analysisData = result;
    allVariables = vars;
    executionSteps = steps;

    // 初回実行時は全変数を選択、継続実行時は新しく登場した変数を自動追加
    if (!isResumeAfterScanf || selectedVariables.size === 0) {
      selectedVariables = new Set(vars);
    } else {
      vars.forEach((v) => {
        if (!prevVarsSet.has(v)) {
          selectedVariables.add(v);
        }
      });
    }

    renderSourceCode(currentSourceCode, result.macro_usages || {});
    viewToolbar.classList.remove("hidden");

    let nextIdx = Math.max(0, Math.min(targetStepIdx, executionSteps.length - 1));

    // 同一行に連続する2つ目のscanf（例: scanf("%d %d", &a, &b)）があればすぐ次の入力待ちへ進める
    if (isResumeAfterScanf) {
      const completedStep = executionSteps[nextIdx];
      const followingStep = executionSteps[nextIdx + 1];
      if (
        completedStep &&
        followingStep &&
        followingStep.is_waiting_input &&
        followingStep.line === completedStep.line
      ) {
        nextIdx = nextIdx + 1;
      }
    }

    currentStepIndex = nextIdx;
    applyAutoViewForCurrentStep();
    syncViewAndRender();

    if (!isResumeAfterScanf) {
      workspace.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (err) {
    showError("予期せぬエラーが発生しました:\n" + err.message);
  } finally {
    runBtn.textContent = "実行（ステップ開始）";
    updateRunButtonState();
  }
}

/**
 * マクロ出現ステップなら設定された遷移先レイアウトへ自動遷移し、
 * 通常ステップならプログラム＋シーケンス図へ戻す
 */
function applyAutoViewForCurrentStep() {
  if (!autoMacroTransition) return;
  const st = executionSteps[currentStepIndex];
  if (!st) return;

  if (st.phase === "macro") {
    viewMode = macroTransitionMode;
  } else {
    viewMode = "code-seq";
  }
}

function syncViewAndRender() {
  if (!analysisData || executionSteps.length === 0) return;

  // タブUIのアクティブ同期
  viewTabs.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.viewMode === viewMode);
  });

  const st = executionSteps[currentStepIndex];
  const isCodeLeft = viewMode === "code-seq" || viewMode === "code-macro";
  const isSeqRight = viewMode === "code-seq" || viewMode === "macro-seq";

  // 左ペイン切替（プログラム または マクロ図）
  leftPaneTitle.textContent = isCodeLeft ? "Cソースコード" : "マクロ展開図";
  codeLineCount.classList.toggle("hidden", !isCodeLeft);
  codeViewerWrapper.classList.toggle("hidden", !isCodeLeft);
  leftMacroWrapper.classList.toggle("hidden", isCodeLeft);

  // 右ペイン切替（シーケンス図 または マクロ図）
  rightPaneTitle.textContent = isSeqRight ? "シーケンス図（連結枠SVG）" : "マクロ展開図";
  diagramControls.classList.toggle("hidden", !isSeqRight);
  varSelectorBar.classList.toggle("hidden", !isSeqRight || allVariables.length === 0);
  diagramViewport.classList.toggle("hidden", !isSeqRight);
  rightMacroWrapper.classList.toggle("hidden", isSeqRight);

  renderVariableSelectorBar();
  updateStepUI();
  updateScanfPromptUI();

  if (isCodeLeft) {
    highlightCodeLines(st);
  } else {
    renderMacroPanelInto(leftMacroWrapper, st, false);
  }

  if (isSeqRight) {
    renderUnifiedSequenceDiagram();
  } else {
    renderMacroPanelInto(rightMacroWrapper, st, st && st.phase === "macro");
  }
}

function renderMacroPanelInto(targetEl, stepObj, showProceedBtn) {
  targetEl.innerHTML = "";
  const macroInfo = stepObj ? stepObj.macro_info : null;
  const allMacros = analysisData ? analysisData.macros || [] : [];
  const panel = SeqRenderer.renderMacroDiagram(macroInfo, allMacros, {
    showProceedToSeqBtn: showProceedBtn && currentStepIndex < executionSteps.length - 1,
    onProceedToSeq: () => {
      if (currentStepIndex < executionSteps.length - 1) {
        currentStepIndex++;
        applyAutoViewForCurrentStep();
        syncViewAndRender();
      }
    },
  });
  targetEl.appendChild(panel);
}

function highlightCodeLines(stepObj) {
  const rows = codeViewerWrapper.querySelectorAll("tr");
  rows.forEach((tr) => {
    tr.classList.remove("active-exec-line");
    tr.classList.remove("macro-def-highlight");
  });
  if (!stepObj) return;

  // マクロ定義行を紫ハイライト
  if (stepObj.macro_info && stepObj.macro_info.items) {
    stepObj.macro_info.items.forEach((item) => {
      const defRow = codeViewerWrapper.querySelector(`tr[data-line="${item.def_line}"]`);
      if (defRow) defRow.classList.add("macro-def-highlight");
    });
  }

  if (stepObj.line) {
    const targetRow = codeViewerWrapper.querySelector(`tr[data-line="${stepObj.line}"]`);
    if (targetRow) {
      targetRow.classList.add("active-exec-line");
      targetRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
}

function updateStepUI() {
  if (executionSteps.length === 0) {
    stepControlBar.classList.add("hidden");
    return;
  }

  stepControlBar.classList.remove("hidden");
  const st = executionSteps[currentStepIndex];
  const suffix = analysisData && !analysisData.is_complete ? "+" : "";
  stepIndicator.textContent = `ステップ ${st.step} / ${executionSteps.length}${suffix}（${st.line}行目）`;

  // フェーズバッジ
  stepPhaseBadge.className = "step-phase-badge";
  if (st.phase === "macro") {
    stepPhaseBadge.textContent = "マクロ展開";
    stepPhaseBadge.classList.add("phase-macro");
  } else if (st.phase === "scanf_waiting") {
    stepPhaseBadge.textContent = "scanf 入力待ち";
    stepPhaseBadge.classList.add("phase-scanf");
  } else {
    stepPhaseBadge.classList.add("hidden");
  }

  prevStepBtn.disabled = currentStepIndex <= 0;
  nextStepBtn.disabled =
    currentStepIndex >= executionSteps.length - 1 || Boolean(st.is_waiting_input);
  skipToEndBtn.disabled =
    currentStepIndex >= executionSteps.length - 1 || Boolean(st.is_waiting_input);
}

/**
 * scanf の瞬間のインライン入力UI、または入力済みscanf値の変更バーを制御
 */
function updateScanfPromptUI() {
  const st = executionSteps[currentStepIndex];
  scanfPromptError.classList.add("hidden");
  scanfPromptError.textContent = "";

  if (st && st.is_waiting_input && st.pending_input) {
    const pi = st.pending_input;
    scanfPromptDesc.textContent = `${pi.line}行目: 変数 ${pi.var_name} (${pi.format_spec}) に読み込む値を入力してください`;
    scanfPromptBar.classList.remove("hidden");
    scanfEditBar.classList.add("hidden");
    scanfValueInput.value = "";
    setTimeout(() => scanfValueInput.focus(), 20);
    return;
  }

  scanfPromptBar.classList.add("hidden");

  // 現在ステップが過去に入力済みの scanf_input イベントを含む場合、再入力ボタンを表示
  if (st && analysisData && analysisData.events) {
    let firstScanfEv = null;
    for (let i = st.start_event_idx; i < st.end_event_idx; i++) {
      const ev = analysisData.events[i];
      if (ev && ev.type === "scanf_input") {
        firstScanfEv = ev;
        break;
      }
    }
    if (firstScanfEv && typeof firstScanfEv.prompt_index === "number") {
      scanfEditText.textContent = `入力済み scanf: ${firstScanfEv.tgt} = ${firstScanfEv.val}`;
      scanfReinputBtn.dataset.promptIndex = String(firstScanfEv.prompt_index);
      scanfEditBar.classList.remove("hidden");
      return;
    }
  }
  scanfEditBar.classList.add("hidden");
}

scanfPromptForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = scanfValueInput.value.trim();
  if (!raw) {
    scanfPromptError.textContent = "値を入力してください。";
    scanfPromptError.classList.remove("hidden");
    scanfValueInput.focus();
    return;
  }
  stdinHistory.push(raw);
  await startOrResumeExecution(currentStepIndex, true);
});

scanfReinputBtn.addEventListener("click", async () => {
  const idx = Number(scanfReinputBtn.dataset.promptIndex);
  if (Number.isNaN(idx)) return;
  // その scanf 以降の入力履歴を切り戻して再入力待ちにする
  stdinHistory = stdinHistory.slice(0, idx);
  await startOrResumeExecution(currentStepIndex, true);
});

// ステップ移動ボタン・キーボード操作
prevStepBtn.addEventListener("click", () => {
  if (currentStepIndex > 0) {
    currentStepIndex--;
    applyAutoViewForCurrentStep();
    syncViewAndRender();
  }
});

nextStepBtn.addEventListener("click", () => {
  const st = executionSteps[currentStepIndex];
  if (st && st.is_waiting_input) return;
  if (currentStepIndex < executionSteps.length - 1) {
    currentStepIndex++;
    applyAutoViewForCurrentStep();
    syncViewAndRender();
  }
});

skipToEndBtn.addEventListener("click", () => {
  if (executionSteps.length === 0) return;
  currentStepIndex = executionSteps.length - 1;
  applyAutoViewForCurrentStep();
  syncViewAndRender();
});

window.addEventListener("keydown", (e) => {
  const activeTag = document.activeElement ? document.activeElement.tagName : "";
  if (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT") return;
  if (!entryArgsModal.classList.contains("hidden")) return;
  if (executionSteps.length === 0) return;

  const st = executionSteps[currentStepIndex];
  if (e.key === "ArrowLeft" && currentStepIndex > 0) {
    e.preventDefault();
    currentStepIndex--;
    applyAutoViewForCurrentStep();
    syncViewAndRender();
  } else if (
    e.key === "ArrowRight" &&
    currentStepIndex < executionSteps.length - 1 &&
    !(st && st.is_waiting_input)
  ) {
    e.preventDefault();
    currentStepIndex++;
    applyAutoViewForCurrentStep();
    syncViewAndRender();
  }
});

// レイアウトタブ＆マクロ遷移設定
viewTabs.forEach((btn) => {
  btn.addEventListener("click", () => {
    viewMode = btn.dataset.viewMode;
    syncViewAndRender();
  });
});

autoMacroCheckbox.addEventListener("change", () => {
  autoMacroTransition = autoMacroCheckbox.checked;
  macroTargetSelect.disabled = !autoMacroTransition;
});

macroTargetSelect.addEventListener("change", () => {
  macroTransitionMode = macroTargetSelect.value;
  const st = executionSteps[currentStepIndex];
  if (st && st.phase === "macro" && autoMacroTransition) {
    viewMode = macroTransitionMode;
    syncViewAndRender();
  }
});

// 変数選択チップバー
function renderVariableSelectorBar() {
  varSelectorBar.innerHTML = "";
  if (allVariables.length === 0) return;

  const label = document.createElement("span");
  label.className = "var-bar-label";
  label.textContent = `表示変数 (${selectedVariables.size}/${allVariables.length}):`;
  varSelectorBar.appendChild(label);

  allVariables.forEach((varName) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = selectedVariables.has(varName);
    btn.className = `var-chip${isActive ? " active" : ""}`;
    btn.textContent = `${isActive ? "✓ " : ""}${varName}`;
    btn.addEventListener("click", () => {
      if (selectedVariables.has(varName)) {
        selectedVariables.delete(varName);
      } else {
        selectedVariables.add(varName);
      }
      renderVariableSelectorBar();
      renderUnifiedSequenceDiagram();
    });
    varSelectorBar.appendChild(btn);
  });
}

function getOrderedSelectedVariables() {
  return allVariables.filter((v) => selectedVariables.has(v));
}

function renderUnifiedSequenceDiagram() {
  const activeVars = getOrderedSelectedVariables();
  diagramCanvas.innerHTML = "";

  if (!analysisData || activeVars.length === 0) {
    enableDiagramControls(false);
    diagramCanvas.innerHTML =
      '<div class="placeholder-text">上の変数ボタンをクリックして表示するシーケンス図を選択してください。</div>';
    return;
  }

  enableDiagramControls(true);
  const currentStep = executionSteps[currentStepIndex];

  const svgEl = SeqRenderer.renderSequenceSvg(analysisData, activeVars, currentStep, {
    onEventClick: (evIdx) => {
      const stepIdx = executionSteps.findIndex(
        (st) => st.phase !== "macro" && evIdx >= st.start_event_idx && evIdx < st.end_event_idx
      );
      if (stepIdx >= 0) {
        currentStepIndex = stepIdx;
        applyAutoViewForCurrentStep();
        syncViewAndRender();
      }
    },
  });

  diagramCanvas.appendChild(svgEl);
  applyZoom();
}

// SVGダウンロード（外部サーバ不要・ローカルSVGそのまま出力）
exportSvgBtn.addEventListener("click", () => {
  const svgEl = diagramCanvas.querySelector("svg");
  if (!svgEl) return;
  const clone = svgEl.cloneNode(true);
  // スタイル埋め込みで単体SVGとしても美しく開けるようにする
  const styleNode = document.createElementNS("http://www.w3.org/2000/svg", "style");
  styleNode.textContent = `
    text { font-family: "Segoe UI", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif; }
    .uml-col-title { font-size: 13px; font-weight: 700; }
    .uml-actor-label, .uml-participant-label { font-size: 12px; font-weight: 700; }
    .uml-msg-label { font-size: 11.5px; font-family: Menlo, Consolas, monospace; font-weight: 600; }
    .uml-group-tab-text { font-size: 11.5px; font-weight: 700; font-family: Menlo, Consolas, monospace; }
    .uml-group-divider-text { font-size: 11px; font-weight: 700; font-family: Menlo, Consolas, monospace; }
  `;
  clone.insertBefore(styleNode, clone.firstChild);

  const serializer = new XMLSerializer();
  const svgText = '<?xml version="1.0" encoding="UTF-8"?>\n' + serializer.serializeToString(clone);
  const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${currentFileName}_step${currentStepIndex + 1}.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
});

// ズーム・ドラッグパン操作
function applyZoom() {
  diagramCanvas.style.transform = `scale(${currentZoom})`;
  zoomLevelText.textContent = `${Math.round(currentZoom * 100)}%`;
}

zoomInBtn.addEventListener("click", () => {
  currentZoom = Math.min(2.5, currentZoom + 0.15);
  applyZoom();
});

zoomOutBtn.addEventListener("click", () => {
  currentZoom = Math.max(0.4, currentZoom - 0.15);
  applyZoom();
});

zoomResetBtn.addEventListener("click", () => {
  currentZoom = 1.0;
  applyZoom();
});

let isPanning = false;
let startPanX = 0;
let startPanY = 0;
let scrollLeftStart = 0;
let scrollTopStart = 0;

diagramViewport.addEventListener("mousedown", (e) => {
  if (e.target.closest("button") || e.target.closest("[data-event-idx]")) return;
  isPanning = true;
  startPanX = e.pageX - diagramViewport.offsetLeft;
  startPanY = e.pageY - diagramViewport.offsetTop;
  scrollLeftStart = diagramViewport.scrollLeft;
  scrollTopStart = diagramViewport.scrollTop;
});

diagramViewport.addEventListener("mouseleave", () => (isPanning = false));
diagramViewport.addEventListener("mouseup", () => (isPanning = false));

diagramViewport.addEventListener("mousemove", (e) => {
  if (!isPanning) return;
  e.preventDefault();
  const x = e.pageX - diagramViewport.offsetLeft;
  const y = e.pageY - diagramViewport.offsetTop;
  diagramViewport.scrollLeft = scrollLeftStart - (x - startPanX);
  diagramViewport.scrollTop = scrollTopStart - (y - startPanY);
});

function enableDiagramControls(enabled) {
  zoomInBtn.disabled = !enabled;
  zoomOutBtn.disabled = !enabled;
  zoomResetBtn.disabled = !enabled;
  exportSvgBtn.disabled = !enabled;
}

function resetExecutionState() {
  stdinHistory = [];
  cliArgsHistory = [];
  analysisData = null;
  allVariables = [];
  selectedVariables.clear();
  executionSteps = [];
  currentStepIndex = 0;
  viewMode = "code-seq";

  viewToolbar.classList.add("hidden");
  varSelectorBar.innerHTML = "";
  varSelectorBar.classList.add("hidden");
  stepControlBar.classList.add("hidden");
  scanfPromptBar.classList.add("hidden");
  scanfEditBar.classList.add("hidden");
  leftMacroWrapper.classList.add("hidden");
  rightMacroWrapper.classList.add("hidden");
  codeViewerWrapper.classList.remove("hidden");
  diagramViewport.classList.remove("hidden");
  leftPaneTitle.textContent = "Cソースコード";
  rightPaneTitle.textContent = "シーケンス図";
  codeLineCount.classList.remove("hidden");
  diagramControls.classList.remove("hidden");

  enableDiagramControls(false);
  diagramCanvas.innerHTML =
    '<div class="placeholder-text">「実行（ステップ開始）」を押すとここにシーケンス図が表示されます。</div>';
}

function showError(msg) {
  errorMessage.textContent = msg;
  errorPanel.classList.remove("hidden");
}

function hideError() {
  errorPanel.classList.add("hidden");
  errorMessage.textContent = "";
}

// ペイン幅リサイズ
let isResizingPane = false;

paneResizer.addEventListener("mousedown", (e) => {
  e.preventDefault();
  isResizingPane = true;
  paneResizer.classList.add("active");
  document.body.classList.add("resizing");
});

window.addEventListener("mousemove", (e) => {
  if (!isResizingPane) return;

  const rect = workspace.getBoundingClientRect();
  const minLeft = 240;
  const minRight = 320;
  const resizerWidth = paneResizer.offsetWidth || 12;

  let newLeftWidth = e.clientX - rect.left - resizerWidth / 2;
  const maxLeft = rect.width - minRight - resizerWidth;
  newLeftWidth = Math.max(minLeft, Math.min(maxLeft, newLeftWidth));

  const percent = (newLeftWidth / rect.width) * 100;
  leftPane.style.flexBasis = `${percent}%`;
});

window.addEventListener("mouseup", () => {
  if (!isResizingPane) return;
  isResizingPane = false;
  paneResizer.classList.remove("active");
  document.body.classList.remove("resizing");
});

paneResizer.addEventListener("dblclick", () => {
  leftPane.style.flexBasis = "42%";
});

// 初期化
initPythonEngine(async () => {
  updateRunButtonState();
  if (currentSourceCode.trim()) {
    await refreshInspectInfo();
  }
}, showError);
