let pyodideInstance = null;
let isEngineReady = false;

async function initPythonEngine(onReadyCallback, onErrorCallback) {
  const engineStatus = document.getElementById("engine-status");
  try {
    pyodideInstance = await loadPyodide();
    engineStatus.textContent = "パッケージ読込中 (pycparser)...";
    await pyodideInstance.loadPackage("micropip");
    const micropip = pyodideInstance.pyimport("micropip");
    await micropip.install("pycparser");

    const response = await fetch("py/analyzer.py?v=" + Date.now());
    if (!response.ok) {
      throw new Error("py/analyzer.py の読み込みに失敗しました。");
    }
    const pyCode = await response.text();
    await pyodideInstance.runPythonAsync(pyCode);

    isEngineReady = true;
    engineStatus.textContent = "準備完了 (Python + pycparser)";
    engineStatus.className = "status-badge ready";
    if (onReadyCallback) onReadyCallback();
  } catch (err) {
    engineStatus.textContent = "エンジン初期化失敗";
    engineStatus.className = "status-badge error";
    if (onErrorCallback) {
      onErrorCallback("Python実行環境の初期化に失敗しました。\n詳細: " + err.message);
    }
  }
}

async function runCAnalysis(cSource, stdinText) {
  pyodideInstance.globals.set("js_c_source", cSource);
  pyodideInstance.globals.set("js_stdin_text", stdinText);
  const jsonResultStr = await pyodideInstance.runPythonAsync(
    "analyze_c_code(js_c_source, js_stdin_text)"
  );
  return JSON.parse(jsonResultStr);
}

async function runMergedPuml(cSource, stdinText, targetVarsList) {
  pyodideInstance.globals.set("js_c_source", cSource);
  pyodideInstance.globals.set("js_stdin_text", stdinText);
  pyodideInstance.globals.set("js_target_vars_json", JSON.stringify(targetVarsList));
  return await pyodideInstance.runPythonAsync(
    "analyze_merged_puml(js_c_source, js_stdin_text, js_target_vars_json)"
  );
}

let currentSourceCode = "";
let currentFileName = "sequence";
let generatedDiagrams = {};
let allVariables = [];
let selectedVariables = new Set();
let currentZoom = 1.0;

const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const selectFileBtn = document.getElementById("select-file-btn");
const fileNameDisplay = document.getElementById("file-name-display");
const stdinInput = document.getElementById("stdin-input");
const scanfBadge = document.getElementById("scanf-badge");
const runBtn = document.getElementById("run-btn");

const errorPanel = document.getElementById("error-panel");
const errorMessage = document.getElementById("error-message");

const workspace = document.getElementById("workspace");
const leftPane = document.getElementById("left-pane");
const paneResizer = document.getElementById("pane-resizer");
const resetSplitBtn = document.getElementById("reset-split-btn");
const mergeDiagramsChk = document.getElementById("merge-diagrams-chk");

const codeViewerWrapper = document.getElementById("code-viewer-wrapper");
const codeLineCount = document.getElementById("code-line-count");

const varSelectorBar = document.getElementById("var-selector-bar");
const selectedVarCount = document.getElementById("selected-var-count");
const selectAllVarsBtn = document.getElementById("select-all-vars-btn");
const clearVarsBtn = document.getElementById("clear-vars-btn");

const diagramViewport = document.getElementById("diagram-viewport");
const diagramCanvas = document.getElementById("diagram-canvas");

const zoomInBtn = document.getElementById("zoom-in-btn");
const zoomOutBtn = document.getElementById("zoom-out-btn");
const zoomResetBtn = document.getElementById("zoom-reset-btn");
const zoomLevelText = document.getElementById("zoom-level");

const togglePumlBtn = document.getElementById("toggle-puml-btn");
const downloadPumlBtn = document.getElementById("download-puml-btn");
const downloadSvgBtn = document.getElementById("download-svg-btn");
const pumlSourceBox = document.getElementById("puml-source-box");
const pumlRawText = document.getElementById("puml-raw-text");
const copyPumlBtn = document.getElementById("copy-puml-btn");

function updateRunButtonState() {
  runBtn.disabled = !(isEngineReady && currentSourceCode.trim().length > 0);
}

// ==========================================
// 1. PCウィンドウ風マウスドラッグによる画面幅調整
// ==========================================
let isResizingPane = false;

paneResizer.addEventListener("mousedown", (e) => {
  e.preventDefault();
  isResizingPane = true;
  workspace.classList.add("is-resizing");
});

document.addEventListener("mousemove", (e) => {
  if (!isResizingPane) return;
  const rect = workspace.getBoundingClientRect();
  const styles = window.getComputedStyle(workspace);
  const padLeft = parseFloat(styles.paddingLeft) || 0;
  const padRight = parseFloat(styles.paddingRight) || 0;
  const innerWidth = rect.width - padLeft - padRight;

  if (innerWidth <= 0) return;

  const offsetX = e.clientX - rect.left - padLeft;
  const resizerHalf = 7;
  const minPx = 180;
  const maxPx = innerWidth - minPx - 14;

  const clampedLeft = Math.max(minPx, Math.min(maxPx, offsetX - resizerHalf));
  leftPane.style.flex = `0 0 ${clampedLeft}px`;
});

document.addEventListener("mouseup", () => {
  if (isResizingPane) {
    isResizingPane = false;
    workspace.classList.remove("is-resizing");
  }
});

resetSplitBtn.addEventListener("click", () => {
  leftPane.style.flex = "0 0 calc(50% - 7px)";
});

// ==========================================
// 2. 統合表示モードの切り替え
// ==========================================
mergeDiagramsChk.addEventListener("change", () => {
  renderSelectedDiagrams();
});

// ==========================================
// 3. ファイルアップロード処理
// ==========================================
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

function handleFile(file) {
  const reader = new FileReader();
  reader.onload = (event) => {
    currentSourceCode = event.target.result;
    currentFileName = file.name.replace(/\.[^/.]+$/, "");
    fileNameDisplay.textContent = file.name;
    hideError();
    renderSourceCode(currentSourceCode);
    detectScanf(currentSourceCode);
    updateRunButtonState();
  };
  reader.onerror = () => showError("ファイルの読み込みに失敗しました。");
  reader.readAsText(file, "UTF-8");
}

function detectScanf(code) {
  const hasScanf = /\bscanf\s*\(/.test(code);
  scanfBadge.classList.toggle("hidden", !hasScanf);
  stdinInput.classList.toggle("highlight-stdin", hasScanf);
}

function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderSourceCode(code) {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  codeLineCount.textContent = `${lines.length} 行`;
  const table = document.createElement("table");
  table.className = "code-table";
  lines.forEach((line, idx) => {
    const tr = document.createElement("tr");
    const tdNum = document.createElement("td");
    tdNum.className = "line-num";
    tdNum.textContent = idx + 1;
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

// ==========================================
// 4. 解析実行＆初期状態ですべての変数を選択
// ==========================================
runBtn.addEventListener("click", async () => {
  if (!isEngineReady || !currentSourceCode) return;
  hideError();
  runBtn.disabled = true;
  runBtn.textContent = "解析・生成中...";
  try {
    const result = await runCAnalysis(currentSourceCode, stdinInput.value || "");
    if (result.status === "error") {
      showError(result.message);
      resetDiagramArea();
      return;
    }
    generatedDiagrams = result.diagrams || {};
    allVariables = result.variables || [];
    if (allVariables.length === 0) {
      showError("シーケンス図の対象となる変数（int, float, double）の操作が見つかりませんでした。");
      resetDiagramArea();
      return;
    }
    // 初期状態はすべての変数が選択されている状態にする
    selectedVariables = new Set(allVariables);
    buildVariableCheckboxes(allVariables);
    await renderSelectedDiagrams();
  } catch (err) {
    showError("予期せぬエラーが発生しました:\n" + err.message);
  } finally {
    runBtn.textContent = "シーケンス図を生成（実行）";
    updateRunButtonState();
  }
});

// ==========================================
// 5. 自由な組み合わせで複数選択できるチェックボックスUI
// ==========================================
function buildVariableCheckboxes(variables) {
  varSelectorBar.innerHTML = "";
  variables.forEach((v) => {
    const label = document.createElement("label");
    label.className = "var-chip" + (selectedVariables.has(v) ? " checked" : "");
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.value = v;
    chk.checked = selectedVariables.has(v);

    chk.addEventListener("change", () => {
      if (chk.checked) {
        selectedVariables.add(v);
        label.classList.add("checked");
      } else {
        selectedVariables.delete(v);
        label.classList.remove("checked");
      }
      renderSelectedDiagrams();
    });

    const span = document.createElement("span");
    span.textContent = v;
    label.appendChild(chk);
    label.appendChild(span);
    varSelectorBar.appendChild(label);
  });
  selectAllVarsBtn.disabled = false;
  clearVarsBtn.disabled = false;
}

selectAllVarsBtn.addEventListener("click", () => {
  selectedVariables = new Set(allVariables);
  syncCheckboxVisuals();
  renderSelectedDiagrams();
});

clearVarsBtn.addEventListener("click", () => {
  selectedVariables.clear();
  syncCheckboxVisuals();
  renderSelectedDiagrams();
});

function syncCheckboxVisuals() {
  varSelectorBar.querySelectorAll(".var-chip").forEach((chip) => {
    const chk = chip.querySelector("input[type='checkbox']");
    const isChecked = selectedVariables.has(chk.value);
    chk.checked = isChecked;
    chip.classList.toggle("checked", isChecked);
  });
}

let renderRequestId = 0;

async function renderSelectedDiagrams() {
  const currentReq = ++renderRequestId;
  const orderedSelected = allVariables.filter((v) => selectedVariables.has(v));
  selectedVarCount.textContent = `${orderedSelected.length} / ${allVariables.length} 個選択中`;

  if (orderedSelected.length === 0) {
    enableDiagramControls(false);
    pumlRawText.value = "";
    diagramCanvas.innerHTML = '<div class="placeholder-text">上のチェックボックスから表示したい変数を自由に選択してください。</div>';
    return;
  }

  enableDiagramControls(true);

  if (mergeDiagramsChk.checked && orderedSelected.length > 1) {
    try {
      const mergedPuml = await runMergedPuml(currentSourceCode, stdinInput.value || "", orderedSelected);
      if (currentReq !== renderRequestId) return;
      diagramCanvas.innerHTML = "";
      pumlRawText.value = mergedPuml;
      const card = createDiagramCard(
        `統合表示: ${orderedSelected.join(", ")}`,
        `${currentFileName}_seq_merged`,
        mergedPuml
      );
      diagramCanvas.appendChild(card);
      return;
    } catch (e) {}
  }

  if (currentReq !== renderRequestId) return;
  diagramCanvas.innerHTML = "";
  const combinedPumlList = [];

  orderedSelected.forEach((varName) => {
    const pumlCode = generatedDiagrams[varName];
    if (!pumlCode) return;
    combinedPumlList.push(`' === 変数: ${varName} ===\n${pumlCode}`);
    const card = createDiagramCard(
      `変数: ${varName}`,
      `${currentFileName}_seq_${varName}`,
      pumlCode
    );
    diagramCanvas.appendChild(card);
  });

  pumlRawText.value = combinedPumlList.join("\n\n");
}

function createDiagramCard(titleText, baseDownloadName, pumlCode) {
  const card = document.createElement("div");
  card.className = "diagram-card";

  const header = document.createElement("div");
  header.className = "diagram-card-header";

  const title = document.createElement("span");
  title.className = "diagram-card-title";
  title.textContent = titleText;

  const actions = document.createElement("div");
  actions.className = "diagram-card-actions";

  const btnPuml = document.createElement("button");
  btnPuml.type = "button";
  btnPuml.className = "btn btn-secondary btn-sm";
  btnPuml.textContent = ".puml";
  btnPuml.addEventListener("click", () => {
    const blob = new Blob([pumlCode], { type: "text/plain;charset=utf-8" });
    triggerDownload(blob, `${baseDownloadName}.puml`);
  });

  const btnImg = document.createElement("button");
  btnImg.type = "button";
  btnImg.className = "btn btn-secondary btn-sm";
  btnImg.textContent = "画像保存";
  btnImg.addEventListener("click", () => {
    const svgEl = body.querySelector("svg");
    if (svgEl) {
      const serializer = new XMLSerializer();
      const svgStr = serializer.serializeToString(svgEl);
      const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
      triggerDownload(blob, `${baseDownloadName}.svg`);
    }
  });

  actions.appendChild(btnPuml);
  actions.appendChild(btnImg);
  header.appendChild(title);
  header.appendChild(actions);

  const body = document.createElement("div");
  body.className = "diagram-card-body";
  body.appendChild(renderLocalSequenceSvg(pumlCode));

  card.appendChild(header);
  card.appendChild(body);
  return card;
}

// ==========================================
// 6. ズーム＆ドラッグパン操作
// ==========================================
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

let isPanning = false, startPanX = 0, startPanY = 0, scrollLeftStart = 0, scrollTopStart = 0;
diagramViewport.addEventListener("mousedown", (e) => {
  if (e.target.closest("button")) return;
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

// ==========================================
// 7. コードコピー＆一括ダウンロード
// ==========================================
togglePumlBtn.addEventListener("click", () => pumlSourceBox.classList.toggle("hidden"));
copyPumlBtn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(pumlRawText.value);
  copyPumlBtn.textContent = "コピー完了";
  setTimeout(() => (copyPumlBtn.textContent = "コピー"), 1500);
});

downloadPumlBtn.addEventListener("click", () => {
  if (!pumlRawText.value) return;
  const blob = new Blob([pumlRawText.value], { type: "text/plain;charset=utf-8" });
  triggerDownload(blob, `${currentFileName}_seq_selected.puml`);
});

downloadSvgBtn.addEventListener("click", () => {
  const cards = diagramCanvas.querySelectorAll(".diagram-card");
  cards.forEach((card, idx) => {
    const title = card.querySelector(".diagram-card-title").textContent.replace(/^変数:\s*/, "").replace(/[^a-zA-Z0-9_-]+/g, "_");
    const svgEl = card.querySelector("svg");
    if (svgEl) {
      const serializer = new XMLSerializer();
      const svgStr = serializer.serializeToString(svgEl);
      const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
      setTimeout(() => {
        triggerDownload(blob, `${currentFileName}_seq_${title || idx}.svg`);
      }, idx * 150);
    }
  });
});

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function enableDiagramControls(enabled) {
  zoomInBtn.disabled = !enabled;
  zoomOutBtn.disabled = !enabled;
  zoomResetBtn.disabled = !enabled;
  togglePumlBtn.disabled = !enabled;
  downloadPumlBtn.disabled = !enabled;
  downloadSvgBtn.disabled = !enabled;
}

function resetDiagramArea() {
  allVariables = [];
  selectedVariables.clear();
  varSelectorBar.innerHTML = '<span class="var-bar-placeholder">実行するとここに対象変数の一覧が表示されます（自由な組み合わせで複数選択可）</span>';
  selectedVarCount.textContent = "0 個選択中";
  selectAllVarsBtn.disabled = true;
  clearVarsBtn.disabled = true;
  enableDiagramControls(false);
  diagramCanvas.innerHTML = '<div class="placeholder-text">「シーケンス図を生成（実行）」を押すとここに図が表示されます。</div>';
}

function showError(msg) {
  errorMessage.textContent = msg;
  errorPanel.classList.remove("hidden");
}

function hideError() {
  errorPanel.classList.add("hidden");
  errorMessage.textContent = "";
}

initPythonEngine(updateRunButtonState, showError);
