const PLANTUML_SERVER_URL = "https://www.plantuml.com/plantuml/svg/";

// DOM要素の取得
const engineStatus = document.getElementById("engine-status");
const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("c-file-input");
const fileNameDisplay = document.getElementById("file-name-display");
const stdinInput = document.getElementById("stdin-input");
const scanfBadge = document.getElementById("scanf-badge");
const runBtn = document.getElementById("run-btn");
const errorPanel = document.getElementById("error-panel");

const workspace = document.getElementById("workspace");
const leftPane = document.getElementById("left-pane");
const paneResizer = document.getElementById("pane-resizer");

const codeLineCount = document.getElementById("code-line-count");
const codeViewerWrapper = document.getElementById("code-viewer-wrapper");

const varSelectorBar = document.getElementById("var-selector-bar");
const diagramViewport = document.getElementById("diagram-viewport");
const diagramCanvas = document.getElementById("diagram-canvas");

const zoomOutBtn = document.getElementById("zoom-out-btn");
const zoomLevelText = document.getElementById("zoom-level");
const zoomInBtn = document.getElementById("zoom-in-btn");
const zoomResetBtn = document.getElementById("zoom-reset-btn");

// アプリケーション状態
let isEngineReady = false;
let currentSourceCode = "";
let currentFileName = "";
let allVariables = [];
let selectedVariables = new Set();
let generatedDiagrams = {};
let currentZoom = 1.0;

// --- 1. Pyodide 初期化 ---
window.addEventListener("DOMContentLoaded", async () => {
  try {
    await window.initPyodideEngine((msg, state) => {
      engineStatus.textContent = msg;
      engineStatus.className = `status-badge status-${state}`;
    });
    isEngineReady = true;
    updateRunButtonState();
  } catch (err) {
    console.error(err);
  }
});

function updateRunButtonState() {
  runBtn.disabled = !(isEngineReady && currentSourceCode.trim().length > 0);
}

// --- 2. ファイル読み込み（選択 & ドラッグ＆ドロップ） ---
fileInput.addEventListener("change", (e) => {
  if (e.target.files && e.target.files.length > 0) {
    loadCFile(e.target.files[0]);
  }
});

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("drag-over");
});

dropZone.addEventListener("dragleave", () => {
  dropZone.classList.remove("drag-over");
});

dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("drag-over");
  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    loadCFile(e.dataTransfer.files[0]);
  }
});

function loadCFile(file) {
  currentFileName = file.name;
  fileNameDisplay.textContent = file.name;

  const reader = new FileReader();
  reader.onload = (event) => {
    currentSourceCode = event.target.result;
    hideError();
    renderSourceCode(currentSourceCode);
    detectScanfUsage(currentSourceCode);
    resetDiagramArea();
    updateRunButtonState();
  };
  reader.readAsText(file, "UTF-8");
}

function detectScanfUsage(code) {
  const hasScanf = /\bscanf\s*\(/.test(code);
  if (hasScanf) {
    scanfBadge.classList.remove("hidden");
    stdinInput.classList.add("highlight-stdin");
  } else {
    scanfBadge.classList.add("hidden");
    stdinInput.classList.remove("highlight-stdin");
  }
}

// --- 3. Cソースコード表示（行番号 + シンタックスハイライト） ---
function renderSourceCode(code) {
  const normalized = code.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  codeLineCount.textContent = `${lines.length} 行`;

  const table = document.createElement("table");
  table.className = "code-table";
  const tbody = document.createElement("tbody");

  lines.forEach((lineText, idx) => {
    const tr = document.createElement("tr");

    const tdNum = document.createElement("td");
    tdNum.className = "line-num";
    tdNum.textContent = String(idx + 1);

    const tdCode = document.createElement("td");
    tdCode.className = "line-code";
    const codeEl = document.createElement("code");
    codeEl.className = "language-c";
    codeEl.textContent = lineText === "" ? " " : lineText;

    if (window.hljs) {
      window.hljs.highlightElement(codeEl);
    }

    tdCode.appendChild(codeEl);
    tr.appendChild(tdNum);
    tr.appendChild(tdCode);
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  codeViewerWrapper.innerHTML = "";
  codeViewerWrapper.appendChild(table);
}

// --- 4. 解析実行・シーケンス図生成 ---
runBtn.addEventListener("click", async () => {
  if (!isEngineReady || !currentSourceCode.trim()) return;

  hideError();
  runBtn.disabled = true;
  runBtn.textContent = "解析・生成中...";

  try {
    const result = await window.runCAnalysis(currentSourceCode, stdinInput.value);

    if (result.status === "error") {
      showError(result.message);
      resetDiagramArea();
      return;
    }

    allVariables = result.variables || [];
    generatedDiagrams = result.diagrams || {};
    selectedVariables = new Set(allVariables);

    if (allVariables.length === 0) {
      showError("可視化対象の変数イベントが見つかりませんでした。");
      resetDiagramArea();
      return;
    }

    currentZoom = 1.0;
    applyZoom();
    renderVariableSelectorBar();
    renderSelectedDiagrams();

    workspace.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError(`予期せぬエラーが発生しました:\n${err.message || err}`);
  } finally {
    runBtn.textContent = "シーケンス図を生成（実行）";
    updateRunButtonState();
  }
});

// --- 5. 複数変数選択チップバー ---
function renderVariableSelectorBar() {
  varSelectorBar.innerHTML = "";
  if (allVariables.length === 0) {
    varSelectorBar.classList.add("hidden");
    return;
  }

  varSelectorBar.classList.remove("hidden");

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
      renderSelectedDiagrams();
    });
    varSelectorBar.appendChild(btn);
  });
}

function getOrderedSelectedVariables() {
  return allVariables.filter((v) => selectedVariables.has(v));
}

// --- 6. PlantUML エンコード & SVG描画 ---
function encode6bit(b) {
  if (b < 10) return String.fromCharCode(48 + b);
  b -= 10;
  if (b < 26) return String.fromCharCode(65 + b);
  b -= 26;
  if (b < 26) return String.fromCharCode(97 + b);
  b -= 26;
  if (b === 0) return "-";
  if (b === 1) return "_";
  return "?";
}

function append3bytes(b1, b2, b3) {
  const c1 = b1 >> 2;
  const c2 = ((b1 & 0x3) << 4) | (b2 >> 4);
  const c3 = ((b2 & 0xf) << 2) | (b3 >> 6);
  const c4 = b3 & 0x3f;
  return (
    encode6bit(c1 & 0x3f) +
    encode6bit(c2 & 0x3f) +
    encode6bit(c3 & 0x3f) +
    encode6bit(c4 & 0x3f)
  );
}

function encodePlantUml(data) {
  let r = "";
  for (let i = 0; i < data.length; i += 3) {
    if (i + 2 === data.length) {
      r += append3bytes(data[i], data[i + 1], 0);
    } else if (i + 1 === data.length) {
      r += append3bytes(data[i], 0, 0);
    } else {
      r += append3bytes(data[i], data[i + 1], data[i + 2]);
    }
  }
  return r;
}

function buildPlantUmlImageUrl(pumlText) {
  const utf8 = new TextEncoder().encode(pumlText);
  const deflated = window.pako.deflateRaw(utf8, { level: 9 });
  const encoded = encodePlantUml(deflated);
  return PLANTUML_SERVER_URL + encoded;
}

function renderSelectedDiagrams() {
  const activeVars = getOrderedSelectedVariables();
  diagramCanvas.innerHTML = "";

  if (activeVars.length === 0) {
    enableDiagramControls(false);
    diagramCanvas.innerHTML =
      '<div class="placeholder-text">上の変数ボタンをクリックして表示するシーケンス図を選択してください。</div>';
    return;
  }

  enableDiagramControls(true);

  activeVars.forEach((varName) => {
    const pumlText = generatedDiagrams[varName] || "";
    const imageUrl = buildPlantUmlImageUrl(pumlText);

    const card = document.createElement("div");
    card.className = "diagram-card";

    const cardHeader = document.createElement("div");
    cardHeader.className = "diagram-card-header";
    cardHeader.innerHTML = `<h3>変数: ${escapeHtml(varName)}</h3>`;

    const cardBody = document.createElement("div");
    cardBody.className = "diagram-card-body";

    const loadingMsg = document.createElement("div");
    loadingMsg.className = "diagram-loading";
    loadingMsg.textContent = "PlantUMLサーバーから図を取得中...";
    cardBody.appendChild(loadingMsg);

    const img = document.createElement("img");
    img.alt = `変数 ${varName} のシーケンス図`;
    img.className = "sequence-svg-img hidden";
    img.onload = () => {
      loadingMsg.remove();
      img.classList.remove("hidden");
    };
    img.onerror = () => {
      loadingMsg.textContent = "シーケンス図の取得に失敗しました（ネットワーク接続またはPlantUMLサーバーを確認してください）。";
      loadingMsg.classList.add("diagram-error-text");
    };
    img.src = imageUrl;

    cardBody.appendChild(img);
    card.appendChild(cardHeader);
    card.appendChild(cardBody);
    diagramCanvas.appendChild(card);
  });
}

// --- 7. ズーム・パン操作 ---
function applyZoom() {
  diagramCanvas.style.transform = `scale(${currentZoom})`;
  diagramCanvas.style.transformOrigin = "top left";
  zoomLevelText.textContent = `${Math.round(currentZoom * 100)}%`;
}

zoomInBtn.addEventListener("click", () => {
  currentZoom = Math.min(2.5, Number((currentZoom + 0.15).toFixed(2)));
  applyZoom();
});

zoomOutBtn.addEventListener("click", () => {
  currentZoom = Math.max(0.4, Number((currentZoom - 0.15).toFixed(2)));
  applyZoom();
});

zoomResetBtn.addEventListener("click", () => {
  currentZoom = 1.0;
  applyZoom();
});

let isPanning = false;
let panStartX = 0;
let panStartY = 0;
let scrollStartLeft = 0;
let scrollStartTop = 0;

diagramViewport.addEventListener("mousedown", (e) => {
  if (e.button !== 0) return;
  isPanning = true;
  diagramViewport.classList.add("panning");
  panStartX = e.clientX;
  panStartY = e.clientY;
  scrollStartLeft = diagramViewport.scrollLeft;
  scrollStartTop = diagramViewport.scrollTop;
});

window.addEventListener("mousemove", (e) => {
  if (!isPanning) return;
  const dx = e.clientX - panStartX;
  const dy = e.clientY - panStartY;
  diagramViewport.scrollLeft = scrollStartLeft - dx;
  diagramViewport.scrollTop = scrollStartTop - dy;
});

window.addEventListener("mouseup", () => {
  if (isPanning) {
    isPanning = false;
    diagramViewport.classList.remove("panning");
  }
});

// --- 8. 左右ペイン幅のリサイズ調整 ---
let isResizing = false;

paneResizer.addEventListener("mousedown", (e) => {
  e.preventDefault();
  isResizing = true;
  paneResizer.classList.add("active");
  document.body.style.cursor = "col-resize";
});

window.addEventListener("mousemove", (e) => {
  if (!isResizing) return;
  const rect = workspace.getBoundingClientRect();
  const minLeft = 220;
  const maxLeft = rect.width - 300;
  let newLeftWidth = e.clientX - rect.left;
  newLeftWidth = Math.max(minLeft, Math.min(maxLeft, newLeftWidth));
  leftPane.style.width = `${newLeftWidth}px`;
});

window.addEventListener("mouseup", () => {
  if (isResizing) {
    isResizing = false;
    paneResizer.classList.remove("active");
    document.body.style.cursor = "";
  }
});

paneResizer.addEventListener("dblclick", () => {
  leftPane.style.width = "42%";
});

// --- 9. ユーティリティ ---
function enableDiagramControls(enabled) {
  zoomInBtn.disabled = !enabled;
  zoomOutBtn.disabled = !enabled;
  zoomResetBtn.disabled = !enabled;
}

function resetDiagramArea() {
  allVariables = [];
  selectedVariables.clear();
  generatedDiagrams = {};
  varSelectorBar.innerHTML = "";
  varSelectorBar.classList.add("hidden");
  enableDiagramControls(false);
  diagramCanvas.innerHTML =
    '<div class="placeholder-text">「シーケンス図を生成（実行）」を押すとここに図が表示されます。</div>';
}

function showError(msg) {
  errorPanel.textContent = msg;
  errorPanel.classList.remove("hidden");
}

function hideError() {
  errorPanel.textContent = "";
  errorPanel.classList.add("hidden");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
