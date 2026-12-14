const PLANTUML_SERVER_URL = "https://www.plantuml.com/plantuml/svg/";
let currentSourceCode = "";
let currentFileName = "sequence";
let generatedDiagrams = {};
let allVariables = [];
let selectedVariables = new Set(); 
let currentZoom = 1.0;

let executionSteps = [];   // 処理順に記録された全ステップデータ
let currentStepIndex = 0;  // 現在表示中のステップ（0始まり）
let preloadedUrls = new Set();

const stepControlBar = document.getElementById("step-control-bar");
const prevStepBtn = document.getElementById("prev-step-btn");
const nextStepBtn = document.getElementById("next-step-btn");
const stepIndicator = document.getElementById("step-indicator");

const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const selectFileBtn = document.getElementById("select-file-btn");
const fileNameDisplay = document.getElementById("file-name-display");
const stdinInput = document.getElementById("stdin-input");
const scanfBadge = document.getElementById("scanf-badge");
const runBtn = document.getElementById("run-btn");

const errorPanel = document.getElementById("error-panel");
const errorMessage = document.getElementById("error-message");

const codeViewerWrapper = document.getElementById("code-viewer-wrapper");
const codeLineCount = document.getElementById("code-line-count");

const workspace = document.getElementById("workspace");
const leftPane = document.getElementById("left-pane");
const paneResizer = document.getElementById("pane-resizer");
const varSelectorBar = document.getElementById("var-selector-bar");
const diagramViewport = document.getElementById("diagram-viewport");
const diagramCanvas = document.getElementById("diagram-canvas");

const zoomInBtn = document.getElementById("zoom-in-btn");
const zoomOutBtn = document.getElementById("zoom-out-btn");
const zoomResetBtn = document.getElementById("zoom-reset-btn");
const zoomLevelText = document.getElementById("zoom-level");

function updateRunButtonState() {
  runBtn.disabled = !(isEngineReady && currentSourceCode.trim().length > 0);
}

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
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderSourceCode(code) {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  codeLineCount.textContent = `${lines.length} 行`;

  const table = document.createElement("table");
  table.className = "code-table";

  lines.forEach((line, idx) => {
    const tr = document.createElement("tr");
    tr.dataset.line = String(idx + 1);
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
    executionSteps = result.steps || [];
    const vars = result.variables || [];

    if (vars.length === 0 || executionSteps.length === 0) {
      showError("シーケンス図の対象となる変数（int, float, double）の操作が見つかりませんでした。");
      resetDiagramArea();
      return;
    }

    // 全ステップ×全変数のPlantUML画像URLをあらかじめ生成・キャッシュ準備
    prepareAllStepDiagrams(executionSteps, vars);

    allVariables = vars;
    selectedVariables = new Set(vars);
    currentStepIndex = 0;

    renderVariableSelectorBar();
    updateStepUI();
    renderSelectedDiagrams();

    workspace.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    showError("予期せぬエラーが発生しました:\n" + err.message);
  } finally {
    runBtn.textContent = "シーケンス図を生成（実行）";
    updateRunButtonState();
  }
});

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

function buildPlantUmlImageUrl(pumlText) {
  const utf8 = new TextEncoder().encode(pumlText);
  const compressed = pako.deflateRaw(utf8, { level: 9 });
  let encoded = "";
  for (let i = 0; i < compressed.length; i += 3) {
    if (i + 2 === compressed.length) {
      encoded += append3bytes(compressed[i], compressed[i + 1], 0);
    } else if (i + 1 === compressed.length) {
      encoded += append3bytes(compressed[i], 0, 0);
    } else {
      encoded += append3bytes(compressed[i], compressed[i + 1], compressed[i + 2]);
    }
  }
  return PLANTUML_SERVER_URL + encoded;
}

function prepareAllStepDiagrams(steps, vars) {
  preloadedUrls.clear();
  const urlsToPreload = [];

  steps.forEach((stepObj) => {
    stepObj.imageUrls = {};
    vars.forEach((v) => {
      const puml = stepObj.diagrams[v];
      if (puml) {
        const url = buildPlantUmlImageUrl(puml);
        stepObj.imageUrls[v] = url;
        urlsToPreload.push(url);
      }
    });
  });

  // サーバー負荷を抑えつつバックグラウンドで順次SVG画像をプリロード
  let idx = 0;
  function preloadNextBatch() {
    const batchSize = 2;
    for (let i = 0; i < batchSize && idx < urlsToPreload.length; i++, idx++) {
      const url = urlsToPreload[idx];
      if (!preloadedUrls.has(url)) {
        preloadedUrls.add(url);
        const img = new Image();
        img.src = url;
      }
    }
    if (idx < urlsToPreload.length) {
      setTimeout(preloadNextBatch, 120);
    }
  }
  preloadNextBatch();
}

function updateStepUI() {
  if (executionSteps.length === 0) {
    stepControlBar.classList.add("hidden");
    highlightSourceLine(null);
    return;
  }

  stepControlBar.classList.remove("hidden");
  const currentStep = executionSteps[currentStepIndex];
  stepIndicator.textContent = `ステップ ${currentStep.step} / ${executionSteps.length}（${currentStep.line}行目）`;

  prevStepBtn.disabled = currentStepIndex <= 0;
  nextStepBtn.disabled = currentStepIndex >= executionSteps.length - 1;

  highlightSourceLine(currentStep.line);
}

function highlightSourceLine(lineNumber) {
  const rows = codeViewerWrapper.querySelectorAll("tr");
  rows.forEach((tr) => tr.classList.remove("active-exec-line"));

  if (!lineNumber) return;
  const targetRow = codeViewerWrapper.querySelector(`tr[data-line="${lineNumber}"]`);
  if (targetRow) {
    targetRow.classList.add("active-exec-line");
    targetRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

prevStepBtn.addEventListener("click", () => {
  if (currentStepIndex > 0) {
    currentStepIndex--;
    updateStepUI();
    renderSelectedDiagrams();
  }
});

nextStepBtn.addEventListener("click", () => {
  if (currentStepIndex < executionSteps.length - 1) {
    currentStepIndex++;
    updateStepUI();
    renderSelectedDiagrams();
  }
});

// キーボードの左右矢印キー（← / →）でもステップ操作可能にする
window.addEventListener("keydown", (e) => {
  if (document.activeElement === stdinInput) return;
  if (executionSteps.length === 0) return;

  if (e.key === "ArrowLeft" && currentStepIndex > 0) {
    currentStepIndex--;
    updateStepUI();
    renderSelectedDiagrams();
  } else if (e.key === "ArrowRight" && currentStepIndex < executionSteps.length - 1) {
    currentStepIndex++;
    updateStepUI();
    renderSelectedDiagrams();
  }
});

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

  const currentStep = executionSteps[currentStepIndex];
  const stepDiagrams = currentStep ? currentStep.diagrams : generatedDiagrams;
  const stepUrls = currentStep && currentStep.imageUrls ? currentStep.imageUrls : {};

  activeVars.forEach((varName) => {
    const pumlCode = stepDiagrams[varName];
    if (!pumlCode) return;

    const imgUrl = stepUrls[varName] || buildPlantUmlImageUrl(pumlCode);

    const card = document.createElement("div");
    card.className = "diagram-card";
    card.dataset.varName = varName;

    const header = document.createElement("div");
    header.className = "diagram-card-header";
    const title = document.createElement("span");
    title.textContent = `変数: ${varName}`;
    header.appendChild(title);

    const loadingMsg = document.createElement("div");
    loadingMsg.className = "diagram-loading-msg";
    loadingMsg.textContent = "PlantUMLサーバーから図を取得中...";

    const img = document.createElement("img");
    img.alt = `変数 ${varName} のシーケンス図`;
    img.style.display = "none";
    img.onload = () => {
      loadingMsg.remove();
      img.style.display = "block";
    };
    img.onerror = () => {
      loadingMsg.textContent = "画像の取得に失敗しました（ネットワーク接続またはPlantUMLサーバーを確認してください）。";
    };
    img.src = imgUrl;

    card.appendChild(header);
    card.appendChild(loadingMsg);
    card.appendChild(img);
    diagramCanvas.appendChild(card);
  });

  applyZoom();
}

async function downloadSvgFromUrl(svgUrl, filename) {
  try {
    const res = await fetch(svgUrl);
    if (!res.ok) throw new Error("HTTP error");
    const svgText = await res.text();
    const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
    triggerDownload(blob, filename);
  } catch (err) {
    window.open(svgUrl, "_blank");
  }
}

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
}

function resetDiagramArea() {
  allVariables = [];
  selectedVariables.clear();
  executionSteps = [];
  currentStepIndex = 0;
  varSelectorBar.innerHTML = "";
  varSelectorBar.classList.add("hidden");
  stepControlBar.classList.add("hidden");
  highlightSourceLine(null);
  enableDiagramControls(false);
  diagramCanvas.innerHTML =
    '<div class="placeholder-text">「シーケンス図を生成（実行）」を押すとここに図が表示されます。</div>';
}

function showError(msg) {
  errorMessage.textContent = msg;
  errorPanel.classList.remove("hidden");
}

function hideError() {
  errorPanel.classList.add("hidden");
  errorMessage.textContent = "";
}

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
  const minLeft = 220;
  const minRight = 300;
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

initPythonEngine(updateRunButtonState, showError);
