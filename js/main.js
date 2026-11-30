let currentSourceCode = "";
let currentFileName = "sequence";
let generatedDiagrams = {};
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

const codeViewerWrapper = document.getElementById("code-viewer-wrapper");
const codeLineCount = document.getElementById("code-line-count");

const varSelect = document.getElementById("var-select");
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
    const vars = result.variables || [];

    if (vars.length === 0) {
      showError("シーケンス図の対象となる変数（int, float, double）の操作が見つかりませんでした。");
      resetDiagramArea();
      return;
    }

    populateVariableSelector(vars);
    renderDiagramForVariable(vars[0]);
  } catch (err) {
    showError("予期せぬエラーが発生しました:\n" + err.message);
  } finally {
    runBtn.textContent = "シーケンス図を生成（実行）";
    updateRunButtonState();
  }
});

function populateVariableSelector(variables) {
  varSelect.innerHTML = "";
  variables.forEach((v) => {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = `変数: ${v}`;
    varSelect.appendChild(opt);
  });
  varSelect.disabled = false;
  enableDiagramControls(true);
}

varSelect.addEventListener("change", (e) => {
  const selectedVar = e.target.value;
  if (selectedVar && generatedDiagrams[selectedVar]) {
    renderDiagramForVariable(selectedVar);
  }
});

function renderDiagramForVariable(varName) {
  const pumlCode = generatedDiagrams[varName];
  if (!pumlCode) return;

  pumlRawText.value = pumlCode;
  currentZoom = 1.0;
  applyZoom();

  diagramCanvas.innerHTML = "";
  diagramCanvas.appendChild(renderLocalSequenceSvg(pumlCode));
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

togglePumlBtn.addEventListener("click", () => pumlSourceBox.classList.toggle("hidden"));

copyPumlBtn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(pumlRawText.value);
  copyPumlBtn.textContent = "コピー完了";
  setTimeout(() => (copyPumlBtn.textContent = "コピー"), 1500);
});

downloadPumlBtn.addEventListener("click", () => {
  const varName = varSelect.value;
  if (!varName) return;
  const blob = new Blob([pumlRawText.value], { type: "text/plain;charset=utf-8" });
  triggerDownload(blob, `${currentFileName}_seq_${varName}.puml`);
});

downloadSvgBtn.addEventListener("click", () => {
  const varName = varSelect.value;
  if (!varName) return;
  const svgEl = diagramCanvas.querySelector("svg");
  if (svgEl) {
    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svgEl);
    const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
    triggerDownload(blob, `${currentFileName}_seq_${varName}.svg`);
  }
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
  varSelect.innerHTML = '<option value="">-- 変数を選択 --</option>';
  varSelect.disabled = true;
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
