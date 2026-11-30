<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>C言語 変数ライフサイクル・シーケンス図ジェネレーター</title>
  <link rel="stylesheet" href="css/style.css?v=7" />
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/atom-one-dark.min.css" />
</head>
<body>
  <header class="app-header">
    <div class="header-title">
      <h1>C言語 変数ライフサイクル・シーケンス図可視化ツール</h1>
      <span id="engine-status" class="status-badge loading">Pythonエンジン初期化中...</span>
    </div>
    <p class="header-desc">C言語ソースコードをブラウザ上で解析・実行し、変数の値変化をシーケンス図として可視化します。</p>
  </header>

  <section class="control-panel">
    <div class="control-group file-group">
      <label class="group-label">1. Cソースファイル (.c)</label>
      <div id="drop-zone" class="drop-zone">
        <input type="file" id="file-input" accept=".c,.txt" hidden />
        <p id="file-name-display">ここに .c ファイルをドラッグ＆ドロップ、またはクリックして選択</p>
        <button type="button" id="select-file-btn" class="btn btn-secondary">ファイルを選択</button>
      </div>
    </div>

    <div class="control-group stdin-group">
      <div class="label-row">
        <label for="stdin-input" class="group-label">2. 標準入力 (scanf用データ)</label>
        <span id="scanf-badge" class="scanf-badge hidden">scanf 検出: 入力値を記入してください</span>
      </div>
      <textarea id="stdin-input" rows="3" placeholder="例: 10 20&#10;（プログラム内に scanf がある場合、スペースまたは改行区切りで入力値を指定）"></textarea>
    </div>

    <div class="control-group action-group">
      <label class="group-label">3. 解析と生成</label>
      <button type="button" id="run-btn" class="btn btn-primary" disabled>シーケンス図を生成（実行）</button>
    </div>
  </section>

  <!-- 画面表示オプションバー -->
  <section class="view-options-bar">
    <div class="layout-hint-group">
      <span class="option-label">画面幅調整:</span>
      <span class="layout-hint-text">中央の境界線をマウスで左右にドラッグして自由に幅を変更できます</span>
      <button type="button" id="reset-split-btn" class="btn btn-secondary btn-sm">50 : 50 に戻す</button>
    </div>

    <div class="merge-option-group">
      <label class="checkbox-label" title="チェックを入れると、選択したすべての変数を1つのシーケンス図にまとめて表示します">
        <input type="checkbox" id="merge-diagrams-chk" />
        <span>選択変数を1つの図に統合表示</span>
      </label>
    </div>
  </section>

  <div id="error-panel" class="error-panel hidden" role="alert">
    <div class="error-header">エラーが発生しました</div>
    <pre id="error-message" class="error-message"></pre>
  </div>

  <!-- 2ペインワークスペース -->
  <main id="workspace" class="workspace">
    <!-- 左ペイン: ソースコード表示 -->
    <section id="left-pane" class="pane left-pane">
      <div class="pane-header">
        <h2>ソースコード</h2>
        <span id="code-line-count" class="meta-info">0 行</span>
      </div>
      <div id="code-viewer-wrapper" class="code-viewer-wrapper">
        <div class="placeholder-text">ファイルを読み込むとここに行番号付きでコードが表示されます。</div>
      </div>
    </section>

    <!-- ドラッグ可能な境界線（リサイザー） -->
    <div id="pane-resizer" class="pane-resizer" title="左右にドラッグして画面幅を調整">
      <div class="resizer-handle"></div>
    </div>

    <!-- 右ペイン: シーケンス図表示 -->
    <section id="right-pane" class="pane right-pane">
      <div class="pane-header diagram-header">
        <div class="var-select-header">
          <h2>シーケンス図</h2>
          <span id="selected-var-count" class="meta-info">0 個選択中</span>
          <div class="var-bulk-actions">
            <button type="button" id="select-all-vars-btn" class="btn btn-secondary btn-sm" disabled>全選択</button>
            <button type="button" id="clear-vars-btn" class="btn btn-secondary btn-sm" disabled>全解除</button>
          </div>
        </div>

        <div class="diagram-toolbar">
          <div class="zoom-controls">
            <button type="button" id="zoom-out-btn" class="btn btn-icon" title="縮小" disabled>−</button>
            <span id="zoom-level">100%</span>
            <button type="button" id="zoom-in-btn" class="btn btn-icon" title="拡大" disabled>＋</button>
            <button type="button" id="zoom-reset-btn" class="btn btn-secondary btn-sm" disabled>リセット</button>
          </div>
          <div class="export-controls">
            <button type="button" id="toggle-puml-btn" class="btn btn-secondary btn-sm" disabled>PlantUMLコード</button>
            <button type="button" id="download-puml-btn" class="btn btn-secondary btn-sm" disabled>.puml保存</button>
            <button type="button" id="download-svg-btn" class="btn btn-secondary btn-sm" disabled>画像保存</button>
          </div>
        </div>
      </div>

      <!-- 複数変数選択チェックボックスエリア -->
      <div id="var-selector-bar" class="var-selector-bar">
        <span class="var-bar-placeholder">実行するとここに対象変数の一覧が表示されます（自由な組み合わせで複数選択可）</span>
      </div>

      <div id="puml-source-box" class="puml-source-box hidden">
        <div class="puml-box-header">
          <span>生成された PlantUML ソースコード</span>
          <button type="button" id="copy-puml-btn" class="btn btn-secondary btn-sm">コピー</button>
        </div>
        <textarea id="puml-raw-text" readonly rows="8"></textarea>
      </div>

      <div id="diagram-viewport" class="diagram-viewport">
        <div id="diagram-canvas" class="diagram-canvas">
          <div class="placeholder-text">「シーケンス図を生成（実行）」を押すとここに図が表示されます。</div>
        </div>
      </div>
    </section>
  </main>

  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/languages/c.min.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/pako/2.1.0/pako.min.js"></script>
  <script src="https://cdn.jsdelivr.net/pyodide/v0.25.1/full/pyodide.js"></script>

  <script src="js/plantuml-renderer.js?v=7"></script>
  <script src="js/main.js?v=7"></script>
</body>
</html>
