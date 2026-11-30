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

    const response = await fetch("py/analyzer.py?v=8");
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
