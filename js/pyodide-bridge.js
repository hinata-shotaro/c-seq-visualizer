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

    const response = await fetch("py/analyzer.py?v=22");
    if (!response.ok) {
      throw new Error("py/analyzer.py の読み込みに失敗しました。");
    }
    const pyCode = await response.text();
    await pyodideInstance.runPythonAsync(pyCode);

    isEngineReady = true;
    engineStatus.textContent = "準備完了 (Python + pycparser / ローカルSVG描画)";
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

async function inspectCCode(cSource) {
  pyodideInstance.globals.set("js_c_source", cSource);
  const jsonResultStr = await pyodideInstance.runPythonAsync(
    "inspect_c_code(js_c_source)"
  );
  return JSON.parse(jsonResultStr);
}

async function runCAnalysis(
  cSource,
  stdinList = [],
  cliArgsList = [],
  stopOnMissingInput = true,
  mode = "dynamic"
) {
  pyodideInstance.globals.set("js_c_source", cSource);
  pyodideInstance.globals.set("js_stdin_json", JSON.stringify(stdinList || []));
  pyodideInstance.globals.set("js_cli_args_json", JSON.stringify(cliArgsList || []));
  pyodideInstance.globals.set("js_stop_missing", Boolean(stopOnMissingInput));
  pyodideInstance.globals.set("js_mode", mode === "static" ? "static" : "dynamic");
  const jsonResultStr = await pyodideInstance.runPythonAsync(
    "analyze_c_code(js_c_source, js_stdin_json, js_cli_args_json, js_stop_missing, js_mode)"
  );
  return JSON.parse(jsonResultStr);
}
